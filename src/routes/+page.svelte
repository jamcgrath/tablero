<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { SvelteSet } from 'svelte/reactivity';
	import Splash from '$lib/components/Splash.svelte';
	import maskIcon from '$lib/assets/favicon.svg';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let refreshing = $state(false);
	// Transient status (refreshing / errors / note actions). When empty, the header line falls
	// back to the last-updated time so the two aren't shown as separate, redundant "Updated" rows.
	let statusMessage = $state('');
	const headerStatus = $derived(statusMessage || `Updated ${fmtTime(data.lastUpdated)}`);
	let activeTab = $state<'prs' | 'reviews' | 'assigned' | 'local' | 'jira'>('prs');
	let prFilter = $state<'all' | 'open' | 'merged' | 'closed' | 'draft'>('open');
	let reviewFilter = $state<'all' | 'approved' | 'changes' | 'review'>('all');
	let jiraFilter = $state<string>('all'); // 'all' or an exact status name
	let jiraProjectFilter = $state<string>('all'); // 'all' or an exact project key
	// Repo filter is shared across the four repo-bearing tabs (PRs / reviews / assigned / local), the
	// same way `q` is — picking a repo filters "the view." 'all' or an exact "owner/name".
	let repoFilter = $state<string>('all');
	// Background polling: re-fetch every POLL_MS while enabled. Default ON, persisted like the theme.
	let autoRefresh = $state(true);
	const POLL_MS = 5 * 60 * 1000; // 5 min — single knob for the poll interval
	let q = $state('');
	let theme = $state<'light' | 'dark'>('light');
	const openedKeys = new SvelteSet<string>();

	// ── Derived view state ────────────────────────────────────────────────────
	const prsResult = $derived(data.prs.ok ? data.prs.data : null);
	const prsList = $derived(prsResult ? prsResult.prs : []); // already most-recently-updated first
	const reviewsList = $derived(data.reviews.ok ? data.reviews.data : []);
	const assignedList = $derived(data.assigned.ok ? data.assigned.data : []);
	const branchesList = $derived(data.branches.ok ? data.branches.data : []);
	const jiraList = $derived(data.jira.ok ? data.jira.data : []);
	const ticketByKey = $derived(new Map(jiraList.map((t) => [t.key, t] as const)));

	// Repos present across all repo-bearing tabs, deduped + sorted by display name. A branch's repo
	// identity is its GitHub remote when it has one, else the local folder name. Labels collapse the
	// owner via repoName(); acceptable for a single-user tool. Shared by every repo-filter dropdown.
	const repoOptions = $derived.by(() => {
		const set = new Set<string>();
		for (const p of prsList) set.add(p.repo);
		for (const r of reviewsList) set.add(r.repo);
		for (const r of assignedList) set.add(r.repo);
		for (const b of branchesList) set.add(b.remote || b.name);
		return [...set]
			.filter(Boolean)
			.sort((a, b) => repoName(a).localeCompare(repoName(b)) || a.localeCompare(b));
	});
	const matchesRepo = (repo: string) => repoFilter === 'all' || repo === repoFilter;

	const openCount = $derived(prsList.filter((p) => p.state === 'OPEN' && !p.isDraft).length);
	const draftCount = $derived(prsList.filter((p) => p.isDraft).length);
	const mergedCount = $derived(prsList.filter((p) => p.state === 'MERGED').length);
	const closedCount = $derived(prsList.filter((p) => p.state === 'CLOSED').length);
	const visiblePrs = $derived(
		prsList.filter((p) => {
			const statusOk =
				prFilter === 'all'
					? true
					: prFilter === 'open'
						? p.state === 'OPEN' && !p.isDraft
						: prFilter === 'draft'
							? p.isDraft
							: prFilter === 'merged'
								? p.state === 'MERGED'
								: p.state === 'CLOSED';
			if (!statusOk) return false;
			if (reviewFilter === 'approved') return p.reviewDecision === 'APPROVED';
			if (reviewFilter === 'changes') return p.reviewDecision === 'CHANGES_REQUESTED';
			if (reviewFilter === 'review') return p.reviewDecision === 'REVIEW_REQUIRED';
			return true;
		})
	);

	// Free-text search filters whichever tab is showing (title / repo / key / author).
	const ql = $derived(q.trim().toLowerCase());
	// Each list ANDs the shared repo filter with the free-text search; both narrow the same view.
	const prsShown = $derived(
		visiblePrs.filter((p) => matchesRepo(p.repo) && (!ql || `${p.title} ${p.repo} ${p.ticketKey ?? ''} ${p.state}`.toLowerCase().includes(ql)))
	);
	const reviewsShown = $derived(
		reviewsList.filter((r) => matchesRepo(r.repo) && (!ql || `${r.title} ${r.repo} ${r.author}`.toLowerCase().includes(ql)))
	);
	const assignedShown = $derived(
		assignedList.filter((r) => matchesRepo(r.repo) && (!ql || `${r.title} ${r.repo} ${r.author}`.toLowerCase().includes(ql)))
	);
	const branchesShown = $derived(
		branchesList.filter((b) => matchesRepo(b.remote || b.name) && (!ql || `${b.name} ${b.branch} ${b.remote}`.toLowerCase().includes(ql)))
	);
	// Projects present across the not-Done tickets, deduped by key (name for display), sorted by name.
	// Built from the full list so the dropdown is stable; like the repo filter it only renders once
	// there's more than one project to choose.
	const jiraProjects = $derived.by(() => {
		const byKey = new Map<string, string>();
		for (const t of jiraList) if (t.projectKey) byKey.set(t.projectKey, t.projectName || t.projectKey);
		return [...byKey.entries()]
			.map(([key, name]) => ({ key, name }))
			.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
	});
	// The project dropdown is the outermost narrowing: the status stats, their counts, and every
	// downstream filter all describe this project-scoped slice (or the whole list when 'all').
	const jiraByProject = $derived(
		jiraProjectFilter === 'all' ? jiraList : jiraList.filter((t) => t.projectKey === jiraProjectFilter)
	);
	// Distinct statuses present in the project slice, in workflow order, each with its count + tone.
	const STATUS_ORDER = ['Backlog', 'To Do', 'Selected for Development', 'Refining', 'Blocked', 'In Progress', 'In Review', 'Code Review', 'In Test', 'QA'];
	const jiraStatuses = $derived.by(() => {
		const counts = new Map<string, number>();
		const cats = new Map<string, string>();
		for (const t of jiraByProject) {
			counts.set(t.statusName, (counts.get(t.statusName) ?? 0) + 1);
			cats.set(t.statusName, t.statusCategory);
		}
		const rank = (s: string) => {
			const i = STATUS_ORDER.indexOf(s);
			return i === -1 ? 999 : i;
		};
		return [...counts.entries()]
			.map(([name, count]) => ({ name, count, tone: cats.get(name) === 'indeterminate' ? 'blue' : 'gray' }))
			.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
	});
	// Switching projects can strip the active status from the stats row — reset to 'all' so the view
	// never gets stuck on a status the chosen project has none of (which would show an empty table).
	$effect(() => {
		if (jiraFilter !== 'all' && !jiraByProject.some((t) => t.statusName === jiraFilter)) jiraFilter = 'all';
	});
	// Status stat narrows the project slice; free-text search then narrows that.
	const jiraFiltered = $derived(
		jiraFilter === 'all' ? jiraByProject : jiraByProject.filter((t) => t.statusName === jiraFilter)
	);
	const jiraShown = $derived(
		ql
			? jiraFiltered.filter((t) => `${t.key} ${t.summary} ${t.statusName} ${t.projectName}`.toLowerCase().includes(ql))
			: jiraFiltered
	);

	const shownCount = $derived(
		activeTab === 'prs'
			? prsShown.length
			: activeTab === 'reviews'
				? reviewsShown.length
				: activeTab === 'assigned'
					? assignedShown.length
					: activeTab === 'local'
						? branchesShown.length
						: jiraShown.length
	);
	const totalCount = $derived(
		activeTab === 'prs'
			? prsList.length
			: activeTab === 'reviews'
				? reviewsList.length
				: activeTab === 'assigned'
					? assignedList.length
					: activeTab === 'local'
						? branchesList.length
						: jiraList.length
	);

	// ── Actions ───────────────────────────────────────────────────────────────
	onMount(() => {
		theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
		// Reconcile auto-refresh from a prior session — absent key means ON (the default).
		try {
			autoRefresh = localStorage.getItem('autoRefresh') !== 'off';
		} catch {
			/* localStorage unavailable — keep the default */
		}
	});
	function toggleTheme() {
		theme = theme === 'dark' ? 'light' : 'dark';
		document.documentElement.setAttribute('data-theme', theme);
		try {
			localStorage.setItem('theme', theme);
		} catch {
			/* localStorage unavailable — non-persistent toggle is fine */
		}
	}
	function toggleAutoRefresh() {
		autoRefresh = !autoRefresh;
		try {
			localStorage.setItem('autoRefresh', autoRefresh ? 'on' : 'off');
		} catch {
			/* localStorage unavailable — non-persistent toggle is fine */
		}
	}

	// While enabled, poll on the interval but skip when the tab is hidden (no pointless background
	// calls); on returning to a long-hidden tab, catch up once if the data is at least a poll old.
	// Only `autoRefresh` is read synchronously here, so the interval is rebuilt solely when it flips.
	$effect(() => {
		if (!autoRefresh) return;
		const tick = () => {
			if (!document.hidden && !refreshing) refresh({ silent: true });
		};
		const id = setInterval(tick, POLL_MS);
		const onVisible = () => {
			if (document.hidden || refreshing) return;
			if (Date.now() - new Date(data.lastUpdated).getTime() >= POLL_MS) refresh({ silent: true });
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearInterval(id);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	async function copyBranch(branch: string | null) {
		if (!branch) return;
		try {
			await navigator.clipboard.writeText(branch);
			statusMessage = `Copied branch ${branch}`;
		} catch {
			statusMessage = 'Could not copy to clipboard.';
		}
	}

	function onKey(e: KeyboardEvent) {
		const el = e.target as HTMLElement | null;
		if (el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) return;
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		switch (e.key) {
			case '/': e.preventDefault(); document.querySelector<HTMLInputElement>('.search')?.focus(); break;
			case '1': activeTab = 'prs'; break;
			case '2': activeTab = 'reviews'; break;
			case '3': activeTab = 'assigned'; break;
			case '4': activeTab = 'local'; break;
			case '5': activeTab = 'jira'; break;
			case 't': document.querySelector<HTMLFormElement>('.todo-form')?.requestSubmit(); break;
			case 'a': toggleAutoRefresh(); break;
			case 'r': refresh(); break;
		}
	}

	// `silent` polls (auto-refresh) skip the "Refreshing…" flash; the header's "Updated <time>" still
	// advances on its own once the load completes. The guard prevents a poll stacking on a manual one.
	async function refresh({ silent = false }: { silent?: boolean } = {}) {
		if (refreshing) return;
		refreshing = true;
		if (!silent) statusMessage = 'Refreshing…';
		try {
			await invalidateAll();
			if (!silent) statusMessage = ''; // fall back to the refreshed "Updated <time>" in the header
		} catch {
			statusMessage = 'Refresh failed.';
		} finally {
			refreshing = false;
		}
	}

	const handleNoteSubmit = () => {
		return async ({ result, update }: { result: any; update: (opts?: any) => Promise<void> }) => {
			if (result.type === 'success') {
				const key = result.data?.key as string;
				const created = result.data?.created as boolean;
				openedKeys.add(key);
				statusMessage = created
					? `Created note for ${key} and opened it.`
					: `Opened notes for ${key}.`;
			} else if (result.type === 'failure') {
				statusMessage = (result.data?.message as string) ?? 'Note action failed.';
			} else {
				statusMessage = 'Note action failed.';
			}
			await update({ invalidateAll: false });
		};
	};

	const handleTodoSubmit = () => {
		return async ({ result, update }: { result: any; update: (opts?: any) => Promise<void> }) => {
			if (result.type === 'success') {
				statusMessage = 'Opened your Todo list.';
			} else {
				statusMessage = (result.data?.message as string) ?? 'Could not open the Todo list.';
			}
			await update({ invalidateAll: false });
		};
	};

	function hasNotesFor(t: { key: string; hasNotes: boolean }): boolean {
		return t.hasNotes || openedKeys.has(t.key);
	}
	function noteLabel(t: { key: string; hasNotes: boolean }): string {
		return hasNotesFor(t) ? `Open notes for ${t.key}` : `Create note for ${t.key}`;
	}

	// ── Formatting / styling helpers ───────────────────────────────────────────
	function fmtTime(iso: string): string {
		if (!iso) return '';
		const d = new Date(iso);
		return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	}
	function fmtDate(iso: string): string {
		if (!iso) return '';
		const d = new Date(iso);
		return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
	}
	function fmtDateY(iso: string): string {
		if (!iso) return '';
		const d = new Date(iso);
		return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
	}
	function repoName(full: string): string {
		return full.includes('/') ? full.slice(full.lastIndexOf('/') + 1) : full;
	}
	function statusInfo(pr: { state: string; isDraft: boolean }): { label: string; tone: string } {
		if (pr.isDraft) return { label: 'draft', tone: 'gray' };
		if (pr.state === 'OPEN') return { label: 'open', tone: 'green' };
		if (pr.state === 'MERGED') return { label: 'merged', tone: 'purple' };
		return { label: 'closed', tone: 'red' };
	}
	function reviewInfo(d: string | null): { label: string; tone: string } | null {
		switch (d) {
			case 'APPROVED': return { label: 'approved', tone: 'green' };
			case 'CHANGES_REQUESTED': return { label: 'changes', tone: 'red' };
			case 'REVIEW_REQUIRED': return { label: 'review', tone: 'amber' };
			default: return null;
		}
	}
	function ciInfo(s: string | null): { label: string; tone: string } | null {
		switch (s) {
			case 'SUCCESS': return { label: 'CI ✓', tone: 'green' };
			case 'FAILURE':
			case 'ERROR': return { label: 'CI ✗', tone: 'red' };
			case 'PENDING':
			case 'EXPECTED': return { label: 'CI …', tone: 'amber' };
			default: return null;
		}
	}
	function statusTone(category: string): string {
		return category === 'indeterminate' ? 'blue' : 'gray';
	}
</script>

<svelte:head>
	<title>El Tablero de Trabajo</title>
</svelte:head>

<svelte:window onkeydown={onKey} />

<Splash />

{#snippet badge(text: string, toneName: string)}
	<span class="badge {toneName}">{text}</span>
{/snippet}

{#snippet jiraStat(n: number, label: string, toneName: string, value: string)}
	<button type="button" class="stat {toneName}" class:active={jiraFilter === value} aria-pressed={jiraFilter === value} onclick={() => (jiraFilter = value)}>
		<div class="n">{n}</div>
		<div class="l">{label}</div>
	</button>
{/snippet}

{#snippet statFilter(n: number, label: string, toneName: string, value: 'open' | 'merged' | 'closed' | 'draft')}
	<button type="button" class="stat {toneName}" class:active={prFilter === value} aria-pressed={prFilter === value} onclick={() => (prFilter = value)}>
		<div class="n">{n}</div>
		<div class="l">{label}</div>
	</button>
{/snippet}

{#snippet tab(id: typeof activeTab, label: string, count: number, panel: string)}
	<button type="button" class="tab" class:active={activeTab === id} aria-current={activeTab === id} aria-controls={panel} onclick={() => (activeTab = id)}>
		{label} <span class="count">{count}</span>
	</button>
{/snippet}

{#snippet repoSelect()}
	{#if repoOptions.length > 1}
		<select class="select" bind:value={repoFilter} aria-label="Filter by repository">
			<option value="all">All repositories</option>
			{#each repoOptions as repo (repo)}
				<option value={repo}>{repoName(repo)}</option>
			{/each}
		</select>
	{/if}
{/snippet}

<main class="wrap">
	<header class="head">
		<div>
			<h1><img class="title-mask" src={maskIcon} alt="" width="40" height="40" />El Tablero de Trabajo</h1>
			<p class="meta" role="status" aria-live="polite">{headerStatus}</p>
		</div>
		<div style="display:flex; gap:10px; align-items:center">
			<form method="POST" action="?/openTodo" use:enhance={handleTodoSubmit} class="todo-form" style="display:contents">
				<button type="submit" class="btn">Todo</button>
			</form>
			<button type="button" class="btn" onclick={() => refresh()} disabled={refreshing} aria-busy={refreshing}>
				{refreshing ? 'Refreshing…' : 'Refresh'}
			</button>
		</div>
	</header>

	<div class="tabbar">
		<div class="tabs">
			{@render tab('prs', 'Pull requests', openCount, 'panel-prs')}
			{@render tab('reviews', 'Awaiting review', reviewsList.length, 'panel-reviews')}
			{@render tab('assigned', 'Assigned', assignedList.length, 'panel-assigned')}
			{@render tab('local', 'Local work', branchesList.length, 'panel-local')}
			{@render tab('jira', 'Jira', jiraList.length, 'panel-jira')}
		</div>
	</div>

	<!-- ── Pull requests ─────────────────────────────────────────────────── -->
	{#if activeTab === 'prs'}
		<section id="panel-prs" class="sec" aria-label="Pull requests">
			<div class="stats" role="group" aria-label="Filter pull requests by status">
				{@render statFilter(openCount, 'Open', 'green', 'open')}
				{@render statFilter(mergedCount, 'Merged', 'purple', 'merged')}
				{@render statFilter(closedCount, 'Closed', 'red', 'closed')}
				{@render statFilter(draftCount, 'Draft', 'gray', 'draft')}
			</div>

			<div class="toolbar">
				<input type="search" class="search" placeholder="Search title or repo…" bind:value={q} aria-label="Search pull requests" />
				<select class="select" bind:value={prFilter} aria-label="Filter by status">
					<option value="all">All statuses</option>
					<option value="open">Open</option>
					<option value="merged">Merged</option>
					<option value="closed">Closed</option>
					<option value="draft">Draft</option>
				</select>
				<select class="select" bind:value={reviewFilter} aria-label="Filter by review state">
					<option value="all">All reviews</option>
					<option value="approved">Approved</option>
					<option value="changes">Changes requested</option>
					<option value="review">Review required</option>
				</select>
				{@render repoSelect()}
				<span class="shown">{shownCount} of {totalCount}</span>
			</div>

			<table class="tbl" aria-label="My pull requests">
				<thead>
					<tr>
						<th scope="col">Repository</th>
						<th scope="col">Title</th>
						<th scope="col">Ticket</th>
						<th scope="col">Status</th>
						<th scope="col">Review</th>
						<th scope="col">CI</th>
						<th scope="col">Unresolved</th>
						<th scope="col">Created</th>
						<th scope="col">Updated</th>
					</tr>
				</thead>
				<tbody>
					{#if !data.prs.ok}
						<tr><td colspan="9" class="err-cell">⚠ {data.prs.error}</td></tr>
					{:else if prsShown.length === 0}
						<tr><td colspan="9" class="cell-muted" style="text-align:center">{ql ? `No PRs match “${q}”.` : prFilter === 'all' && reviewFilter === 'all' && repoFilter === 'all' ? 'No PRs.' : 'No PRs match the current filters.'}</td></tr>
					{:else}
						{#each prsShown as pr (pr.url)}
							{@const linked = pr.ticketKey ? ticketByKey.get(pr.ticketKey) : undefined}
							{@const st = statusInfo(pr)}
							{@const rv = reviewInfo(pr.reviewDecision)}
							{@const ci = ciInfo(pr.ciState)}
							<tr>
								<td class="repo" title={pr.repo}>{repoName(pr.repo)}</td>
								<td>
									<a href={pr.url} target="_blank" rel="noopener">{pr.title}</a>
									{#if pr.branch}
										<button type="button" class="branch-copy" title="Copy branch name" onclick={() => copyBranch(pr.branch)}>{pr.branch}</button>
									{/if}
								</td>
								<td>
									{#if pr.ticketKey}
										{#if linked}
											<a href={linked.url} class="tkt" target="_blank" rel="noopener" title="{linked.statusName} — open in Jira">{pr.ticketKey}</a>
										{:else}
											<span class="tkt">{pr.ticketKey}</span>
										{/if}
									{:else}
										<span class="cell-muted">—</span>
									{/if}
								</td>
								<td>{@render badge(st.label, st.tone)}</td>
								<td>{#if rv}{@render badge(rv.label, rv.tone)}{:else}<span class="cell-muted">—</span>{/if}</td>
								<td>{#if ci}{@render badge(ci.label, ci.tone)}{:else}<span class="cell-muted">—</span>{/if}</td>
								<td>{#if pr.unresolved > 0}{@render badge(`${pr.unresolved}`, 'red')}{:else}<span class="cell-muted">—</span>{/if}</td>
								<td class="cell-muted">{fmtDateY(pr.createdAt)}</td>
								<td class="cell-muted">{fmtDateY(pr.updatedAt)}</td>
							</tr>
						{/each}
					{/if}
				</tbody>
			</table>
			<p class="meta" style="margin-top:8px">
				Merged &amp; closed cover the last {prsResult?.recentDays ?? 14} days (one sprint){#if prsResult?.capped}; capped at {prsResult.limit} most recent{/if}.
			</p>
		</section>
	{/if}

	<!-- ── Awaiting review ───────────────────────────────────────────────── -->
	{#if activeTab === 'reviews'}
		<section id="panel-reviews" class="sec" aria-label="Awaiting your review">
			<div class="toolbar">
				<input type="search" class="search" placeholder="Search title, repo, or author…" bind:value={q} aria-label="Search review requests" />
				{@render repoSelect()}
				<span class="shown">{shownCount} of {totalCount}</span>
			</div>
			<table class="tbl" aria-label="Pull requests awaiting your review">
				<thead><tr><th scope="col">Repository</th><th scope="col">Title</th><th scope="col">Author</th><th scope="col">Comments</th></tr></thead>
				<tbody>
					{#if !data.reviews.ok}
						<tr><td colspan="4" class="err-cell">⚠ {data.reviews.error}</td></tr>
					{:else if reviewsShown.length === 0}
						<tr><td colspan="4" class={ql || repoFilter !== 'all' ? 'cell-muted' : 'clear'} style="text-align:center">{ql ? `No matches for “${q}”.` : repoFilter !== 'all' ? `No review requests in ${repoName(repoFilter)}.` : '✓ No PRs are waiting on your review.'}</td></tr>
					{:else}
						{#each reviewsShown as r (r.url)}
							<tr>
								<td class="repo" title={r.repo}>{repoName(r.repo)}</td>
								<td><a href={r.url} target="_blank" rel="noopener">{r.title}</a></td>
								<td class="cell-muted">
									{#if r.author}<a href="https://github.com/{r.author}" target="_blank" rel="noopener">{r.author}</a>{:else}—{/if}
								</td>
								<td class="cell-muted">{r.comments}</td>
							</tr>
						{/each}
					{/if}
				</tbody>
			</table>
		</section>
	{/if}

	<!-- ── Assigned ──────────────────────────────────────────────────────── -->
	{#if activeTab === 'assigned'}
		<section id="panel-assigned" class="sec" aria-label="PRs assigned to me">
			<div class="toolbar">
				<input type="search" class="search" placeholder="Search title, repo, or author…" bind:value={q} aria-label="Search assigned PRs" />
				{@render repoSelect()}
				<span class="shown">{shownCount} of {totalCount}</span>
			</div>
			<table class="tbl" aria-label="Open PRs assigned to me">
				<thead><tr><th scope="col">Repository</th><th scope="col">Title</th><th scope="col">Author</th><th scope="col">Comments</th></tr></thead>
				<tbody>
					{#if !data.assigned.ok}
						<tr><td colspan="4" class="err-cell">⚠ {data.assigned.error}</td></tr>
					{:else if assignedShown.length === 0}
						<tr><td colspan="4" class={ql || repoFilter !== 'all' ? 'cell-muted' : 'clear'} style="text-align:center">{ql ? `No matches for “${q}”.` : repoFilter !== 'all' ? `No assigned PRs in ${repoName(repoFilter)}.` : '✓ No PRs assigned to you.'}</td></tr>
					{:else}
						{#each assignedShown as r (r.url)}
							<tr>
								<td class="repo" title={r.repo}>{repoName(r.repo)}</td>
								<td><a href={r.url} target="_blank" rel="noopener">{r.title}</a></td>
								<td class="cell-muted">
									{#if r.author}<a href="https://github.com/{r.author}" target="_blank" rel="noopener">{r.author}</a>{:else}—{/if}
								</td>
								<td class="cell-muted">{r.comments}</td>
							</tr>
						{/each}
					{/if}
				</tbody>
			</table>
		</section>
	{/if}

	<!-- ── Local work ────────────────────────────────────────────────────── -->
	{#if activeTab === 'local'}
		<section id="panel-local" class="sec" aria-label="Local work">
			<div class="toolbar">
				<input type="search" class="search" placeholder="Search repo or branch…" bind:value={q} aria-label="Search local repos" />
				{@render repoSelect()}
				<span class="shown">{shownCount} of {totalCount}</span>
			</div>
			<table class="tbl" aria-label="Local repos with uncommitted or unpushed work">
				<thead><tr><th scope="col">Repo</th><th scope="col">Branch</th><th scope="col">Changes</th><th scope="col">PR</th></tr></thead>
				<tbody>
					{#if !data.branches.ok}
						<tr><td colspan="4" class="err-cell">⚠ {data.branches.error}</td></tr>
					{:else if branchesShown.length === 0}
						<tr><td colspan="4" class={ql || repoFilter !== 'all' ? 'cell-muted' : 'clear'} style="text-align:center">{ql ? `No matches for “${q}”.` : repoFilter !== 'all' ? `No local work in ${repoName(repoFilter)}.` : '✓ All repos clean and pushed.'}</td></tr>
					{:else}
						{#each branchesShown as repo (repo.path)}
							{@const pr = repo.remote ? prsList.find((p) => p.repo === repo.remote && p.branch === repo.branch) : undefined}
							<tr>
								<td class="cell-title" title={repo.path}>{repo.remote ? repoName(repo.remote) : repo.name}</td>
								<td>{#if repo.error}<span class="err-cell">git error</span>{:else}<span class="tkt">{repo.branch}</span>{/if}</td>
								<td>
									{#if !repo.error}
										{#if repo.uncommitted > 0}{@render badge(`${repo.uncommitted} uncommitted`, 'amber')}{/if}
										{#if repo.unpushed > 0}{@render badge(`${repo.unpushed} unpushed`, 'blue')}{/if}
									{/if}
								</td>
								<td>
									{#if pr}
										{@const st = statusInfo(pr)}
										<a href={pr.url} target="_blank" rel="noopener">{@render badge(st.label, st.tone)}</a>
									{:else}
										<span class="cell-muted">—</span>
									{/if}
								</td>
							</tr>
						{/each}
					{/if}
				</tbody>
			</table>
		</section>
	{/if}

	<!-- ── Jira ──────────────────────────────────────────────────────────── -->
	{#if activeTab === 'jira'}
		<section id="panel-jira" class="sec" aria-label="Jira">
			<div class="stats" role="group" aria-label="Filter tickets by status">
				{@render jiraStat(jiraByProject.length, 'All', 'default', 'all')}
				{#each jiraStatuses as s (s.name)}
					{@render jiraStat(s.count, s.name, s.tone, s.name)}
				{/each}
			</div>

			<div class="toolbar">
				<input type="search" class="search" placeholder="Search key, summary, or status…" bind:value={q} aria-label="Search tickets" />
				{#if jiraProjects.length > 1}
					<select class="select" bind:value={jiraProjectFilter} aria-label="Filter by project">
						<option value="all">All projects</option>
						{#each jiraProjects as p (p.key)}
							<option value={p.key}>{p.name}</option>
						{/each}
					</select>
				{/if}
				<span class="shown">{shownCount} of {totalCount}</span>
			</div>

			<table class="tbl" aria-label="Your not-done Jira tickets">
				<thead><tr><th scope="col">Status</th><th scope="col">Key</th><th scope="col">Project</th><th scope="col">Title</th><th scope="col">Updated</th><th scope="col">Notes</th></tr></thead>
				<tbody>
					{#if !data.jira.ok}
						<tr><td colspan="6" class="err-cell">⚠ {data.jira.error}</td></tr>
					{:else if jiraShown.length === 0}
						<tr><td colspan="6" class={ql || jiraList.length ? 'cell-muted' : 'clear'} style="text-align:center">{ql ? `No matches for “${q}”.` : jiraList.length ? 'No tickets in this view.' : '✓ No open tickets assigned to you.'}</td></tr>
					{:else}
						{#each jiraShown as ticket (ticket.key)}
							<tr>
								<td>{@render badge(ticket.statusName, statusTone(ticket.statusCategory))}</td>
								<td><a href={ticket.url} class="tkt" target="_blank" rel="noopener">{ticket.key}</a></td>
								<td class="cell-muted" title={ticket.projectKey}>{ticket.projectName || ticket.projectKey || '—'}</td>
								<td class="cell-title"><a href={ticket.url} target="_blank" rel="noopener">{ticket.summary}</a></td>
								<td class="cell-muted">{fmtDate(ticket.updated)}</td>
								<td>
									<form method="POST" action="?/openNotes" use:enhance={handleNoteSubmit}>
										<input type="hidden" name="key" value={ticket.key} />
										<button type="submit" class="mini-btn" aria-label={noteLabel(ticket)}>
											{hasNotesFor(ticket) ? 'Open notes' : 'Create note'}
										</button>
									</form>
								</td>
							</tr>
						{/each}
					{/if}
				</tbody>
			</table>
		</section>
	{/if}

	<p class="meta" style="margin-top:28px; display:flex; align-items:center; gap:10px">
		<button type="button" onclick={toggleTheme} aria-label="Switch to {theme === 'dark' ? 'light' : 'dark'} mode"
			style="display:inline-flex; align-items:center; border:1px solid var(--border-strong); border-radius:6px; background:transparent; color:inherit; padding:4px 8px; cursor:pointer">
			{#if theme === 'dark'}
				<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
				</svg>
			{:else}
				<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
				</svg>
			{/if}
		</button>
		<button type="button" onclick={toggleAutoRefresh} aria-pressed={autoRefresh} title="Auto-refresh every 5 minutes"
			style="display:inline-flex; align-items:center; border:1px solid var(--border-strong); border-radius:6px; background:transparent; color:inherit; padding:4px 8px; cursor:pointer; opacity:{autoRefresh ? 1 : 0.55}">
			Auto-refresh: {autoRefresh ? 'on' : 'off'}
		</button>
		<span aria-hidden="true">|</span>
		<span>Shortcuts: <kbd>/</kbd> search · <kbd>1</kbd>–<kbd>5</kbd> tabs · <kbd>t</kbd> todo · <kbd>a</kbd> auto · <kbd>r</kbd> refresh</span>
	</p>
</main>
