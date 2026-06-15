import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '$env/dynamic/private';

/*
 * Config for this single-user dashboard. Both secrets and non-secret values come from the
 * environment — put them in `dashboard/.env` (gitignored). See `dashboard/.env.example` for the
 * full list of keys. Only the example file is committed; your real .env stays local.
 */

/** GitHub login — the literal username (NOT an email). `@me` does not work in the raw API. */
export const GITHUB_LOGIN = env.GITHUB_LOGIN ?? '';

/** Jira Cloud site host only, e.g. "your-team.atlassian.net" (no https://, no trailing slash). */
export const JIRA_SITE = env.JIRA_SITE ?? '';

/** Jira account email used for Basic auth. */
export const JIRA_EMAIL = env.JIRA_EMAIL ?? '';

/**
 * Root of the dashboard repo: the default home for notes (see NOTES_BASE) and the repo that's
 * always skipped during the code scan. Notes can be relocated independently via NOTES_DIR.
 */
export const REPO_ROOT = env.REPO_ROOT ?? process.cwd();

/** Parse a comma-separated env value into a trimmed, non-empty list. */
function parseList(value: string | undefined): string[] {
	return (value ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

/** Parent dir(s) auto-scanned for direct-child git repos — comma-separated. New clones appear automatically. */
export const REPOS_DIR: string[] = parseList(env.REPOS_DIR);

/** Explicit absolute paths to extra repos outside REPOS_DIR — comma-separated. Usually empty. */
export const CODE_REPOS: string[] = parseList(env.CODE_REPOS);

/** Repo folder names to skip during the scan — comma-separated. (REPO_ROOT is always skipped.) */
export const CODE_REPOS_EXCLUDE: string[] = parseList(env.CODE_REPOS_EXCLUDE);

/**
 * Where ticket notes are read/written: <NOTES_BASE>/<KEY>/<KEY>.md. Decoupled from the
 * dashboard location — set NOTES_DIR to keep notes anywhere; defaults to REPO_ROOT/Notes so
 * existing setups are unchanged.
 */
export const NOTES_BASE = env.NOTES_DIR ?? path.join(REPO_ROOT, 'Notes');

/** Dashboard app root, resolved from this module (…/dashboard/src/lib/server/config.ts). */
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Stable seed template shipped with the dashboard. Resolved relative to this module so it
 * tracks the app itself (not the notes location) regardless of the process working directory.
 * Override with NOTE_TEMPLATE_PATH. If the file is missing, note seeding falls back to a
 * minimal scaffold.
 */
export const TEMPLATE_PATH =
	env.NOTE_TEMPLATE_PATH ?? path.join(APP_ROOT, 'templates', 'note-template.md');

/**
 * macOS app to open a ticket's notes folder in (used via `open -a`). Blank by default → opens in
 * the OS default app / Finder. Set an app name (e.g. `Typora`, `Visual Studio Code`) to override.
 */
export const NOTES_EDITOR = env.NOTES_EDITOR ?? '';

/**
 * Cross-platform override: explicit command to open a notes folder — runs `<cmd> <dir>` on any OS.
 * Leave blank to use the OS default (macOS: NOTES_EDITOR via `open`; Windows: Explorer; Linux:
 * xdg-open). Examples: `code` (VS Code), `typora`.
 */
export const NOTES_OPEN_CMD = env.NOTES_OPEN_CMD ?? '';

/** Cap on authored PRs fetched (most-recently-updated first). Surfaced in the UI. */
export const PR_FETCH_LIMIT = 50;

// ── Tokens ────────────────────────────────────────────────────────────────────
export const GITHUB_TOKEN = env.GITHUB_TOKEN ?? '';
export const JIRA_API_TOKEN = env.JIRA_API_TOKEN ?? '';

/** True when a required value is unset (empty or a leftover TODO placeholder). */
export function isPlaceholder(value: string): boolean {
	return value === '' || value.startsWith('TODO');
}
