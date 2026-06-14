import path from 'node:path';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CODE_REPOS, CODE_REPOS_EXCLUDE, REPO_ROOT, REPOS_DIR } from './config';

const execFileP = promisify(execFile);

export type RepoStatus = {
	path: string;
	name: string;
	branch: string;
	uncommitted: number;
	unpushed: number;
	remote: string; // GitHub "owner/name" from origin, for matching to PRs
	error?: string;
};

async function git(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execFileP('git', args, { cwd });
	return stdout;
}

/** Parse a GitHub origin URL (ssh or https) into "owner/name". */
function parseRemote(url: string): string {
	const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
	return m ? `${m[1]}/${m[2]}` : '';
}

async function inspectRepo(repoPath: string): Promise<RepoStatus> {
	const name = path.basename(repoPath);
	try {
		const branch = (await git(repoPath, ['branch', '--show-current'])).trim() || '(detached)';

		const porcelain = await git(repoPath, ['status', '--porcelain']);
		const uncommitted = porcelain.split('\n').filter((line) => line.trim() !== '').length;

		// Origin remote (GitHub "owner/name", for PR matching). Its presence also gates the unpushed
		// count below, so we don't spawn a separate `git remote` just to check for one.
		let remote = '';
		let hasRemote = false;
		try {
			const url = (await git(repoPath, ['remote', 'get-url', 'origin'])).trim();
			hasRemote = url !== '';
			remote = parseRemote(url);
		} catch {
			// no origin remote
		}

		// Unpushed = commits on HEAD not reachable from ANY remote-tracking ref. Correct whether or
		// not the branch has a configured upstream (a fresh worktree branch usually doesn't) and —
		// unlike diffing against the upstream or a guessed default branch — it reports 0 for a branch
		// pushed without `-u`. Skipped when there's no remote, so a purely local repo doesn't count
		// its whole history as "unpushed".
		let unpushed = 0;
		if (hasRemote) {
			try {
				const out = await git(repoPath, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
				unpushed = Number(out.trim()) || 0;
			} catch {
				unpushed = 0; // unborn/detached HEAD with no commits, or rev-list unavailable
			}
		}

		return { path: repoPath, name, branch, uncommitted, unpushed, remote };
	} catch (err) {
		return { path: repoPath, name, branch: '', uncommitted: 0, unpushed: 0, remote: '', error: (err as Error).message };
	}
}

/**
 * Every worktree (main + linked) for the repo at `repoPath`, by absolute path. `git worktree
 * list` reports them wherever they live on disk, which is what makes discovery independent of
 * where Claude (or you) happen to put a worktree. Falls back to just `repoPath` if the command
 * isn't available or the path isn't a git repo.
 */
async function listWorktrees(repoPath: string): Promise<string[]> {
	try {
		const out = await git(repoPath, ['worktree', 'list', '--porcelain']);
		const paths: string[] = [];
		// Porcelain output is blank-line-separated blocks, each starting with `worktree <path>`.
		// Skip `bare` repos (no working tree to inspect) and `prunable` entries (the directory is
		// gone but not yet `git worktree prune`d — inspecting it would just spawn git in a missing
		// cwd and surface a phantom error row). The main worktree is always listed first.
		for (const block of out.split('\n\n')) {
			if (/^bare$/m.test(block) || /^prunable /m.test(block)) continue;
			const m = block.match(/^worktree (.+)/m);
			if (m) paths.push(m[1].trim());
		}
		return paths;
	} catch {
		return [repoPath];
	}
}

/**
 * The canonical absolute path of `repoPath`'s main worktree, per git itself — so it matches the
 * paths `git worktree list` reports regardless of how the path is spelled in config (trailing
 * slash, case, symlinked home). Falls back to `repoPath` if git can't resolve it.
 */
async function mainWorktree(repoPath: string): Promise<string> {
	try {
		return (await git(repoPath, ['rev-parse', '--show-toplevel'])).trim();
	} catch {
		return repoPath;
	}
}

async function isGitRepo(dir: string): Promise<boolean> {
	try {
		await fsp.access(path.join(dir, '.git')); // .git dir (or file, for worktrees)
		return true;
	} catch {
		return false;
	}
}

/** Direct-child git repos under each REPOS_DIR parent. Missing/unreadable parents are skipped. */
async function discoverRepos(): Promise<string[]> {
	const found: string[] = [];
	for (const root of REPOS_DIR) {
		let entries;
		try {
			entries = await fsp.readdir(root, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const full = path.join(root, entry.name);
			if (await isGitRepo(full)) found.push(full);
		}
	}
	return found;
}

/**
 * Section 3 — auto-discovers git repos under REPOS_DIR (plus any explicit CODE_REPOS) and lists
 * each of their worktrees (main + linked) that has uncommitted or unpushed work. Worktrees are
 * enumerated via `git worktree list`, so they show up wherever they live on disk. The notes repo's
 * MAIN checkout (REPO_ROOT) is skipped — but its linked worktrees are kept, so active dashboard
 * work surfaces. Any CODE_REPOS_EXCLUDE repo is dropped entirely, worktrees included. A row appears
 * only if it is dirty OR has unpushed commits (or errored, so misconfig stays visible).
 */
export async function getLocalBranches(): Promise<RepoStatus[]> {
	const discovered = await discoverRepos();
	const exclude = new Set(CODE_REPOS_EXCLUDE);
	const isExcluded = (p: string) => exclude.has(path.basename(p));

	// Seed worktree enumeration from every known repo, INCLUDING the notes repo — so worktrees
	// spun up to work on the dashboard (which lives under REPO_ROOT) are found wherever they are.
	const seeds = [...new Set([...CODE_REPOS, ...discovered, REPO_ROOT])].filter((p) => !isExcluded(p));

	// Resolve the notes repo's main checkout to git's own canonical path so the filter below holds
	// regardless of how REPO_ROOT is spelled in config (trailing slash, case, symlink).
	const notesMain = await mainWorktree(REPO_ROOT);

	// Expand each seed into its worktrees (main listed first). Drop a whole group when its main repo
	// is excluded — that catches an excluded repo's differently-named linked worktrees too. Then
	// dedupe (a sibling worktree and the main both list the full set) and drop only the notes repo's
	// main checkout, keeping its linked worktrees.
	const groups = await Promise.all(seeds.map(listWorktrees));
	const paths = [...new Set(groups.filter((wts) => wts[0] && !isExcluded(wts[0])).flat())]
		.filter((p) => p !== notesMain)
		.sort();

	const results = await Promise.all(paths.map(inspectRepo));
	return results.filter((r) => r.error || r.uncommitted > 0 || r.unpushed > 0);
}
