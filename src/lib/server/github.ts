import { GITHUB_LOGIN, GITHUB_TOKEN, PR_FETCH_LIMIT, isPlaceholder } from './config';

export type PrState = 'OPEN' | 'CLOSED' | 'MERGED';

/** GitHub StatusState rollup over the latest commit's checks + statuses; null when none exist. */
export type CiState = 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null;

export type PrItem = {
	number: number;
	title: string;
	url: string;
	state: PrState;
	repo: string;
	branch: string | null;
	comments: number;
	ticketKey: string | null;
	ciState: CiState;
	reviewDecision: string | null; // APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED | null
	unresolved: number; // count of unresolved review threads
	isDraft: boolean;
	createdAt: string;
	updatedAt: string;
};

export type MyPrsResult = {
	prs: PrItem[];
	totalMatches: number;
	limit: number;
	capped: boolean;
	recentDays: number;
};

export type ReviewItem = {
	number: number;
	title: string;
	url: string;
	repo: string;
	comments: number;
	author: string;
};

const BRANCH_KEY = /^([A-Z][A-Z0-9]+-\d+)/;
const TITLE_KEY = /^\W*([A-Z][A-Z0-9]+-\d+)/;

/** Leading ticket key from the branch name; falls back to the (near-leading) key in the title. */
export function parseTicketKey(branch: string | null, title: string): string | null {
	const fromBranch = branch?.match(BRANCH_KEY);
	if (fromBranch) return fromBranch[1];
	const fromTitle = title.match(TITLE_KEY);
	return fromTitle ? fromTitle[1] : null;
}

function assertGithubConfig(): void {
	if (!GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set — add it to dashboard/.env.');
	if (isPlaceholder(GITHUB_LOGIN)) throw new Error('GITHUB_LOGIN is not set — add it to dashboard/.env.');
}

function restHeaders(): Record<string, string> {
	return {
		Authorization: `Bearer ${GITHUB_TOKEN}`,
		Accept: 'application/vnd.github+json',
		'X-GitHub-Api-Version': '2022-11-28'
	};
}

function repoFromHtmlUrl(htmlUrl: string): string {
	const m = htmlUrl.match(/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\//);
	return m ? m[1] : '';
}

async function githubGraphQL<T>(query: string, variables: Record<string, unknown>): Promise<T> {
	const res = await fetch('https://api.github.com/graphql', {
		method: 'POST',
		headers: { ...restHeaders(), 'Content-Type': 'application/json' },
		body: JSON.stringify({ query, variables })
	});
	if (!res.ok) throw new Error(`GitHub GraphQL ${res.status}: ${await res.text()}`);
	const json = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
	// Return partial data when present: a field-level permission error (e.g. on statusCheckRollup
	// when the token lacks Checks/Commit-statuses read) shouldn't sink the whole PR list — that CI
	// field just comes back null. Only fail when there is no data at all.
	if (!json.data) {
		const reason = json.errors?.map((e) => e.message).join('; ') ?? 'no data returned';
		throw new Error(`GitHub GraphQL: ${reason}`);
	}
	return json.data;
}

const MY_PRS_QUERY = `
	query ($q: String!, $first: Int!) {
		search(query: $q, type: ISSUE, first: $first) {
			issueCount
			nodes {
				... on PullRequest {
					number
					title
					url
					state
					isDraft
					reviewDecision
					createdAt
					updatedAt
					headRefName
					comments { totalCount }
					reviewThreads(first: 100) { nodes { isResolved } }
					repository { nameWithOwner }
					commits(last: 1) {
						nodes {
							commit {
								statusCheckRollup { state }
							}
						}
					}
				}
			}
		}
	}
`;

type GraphQLPrNode = {
	number?: number;
	title?: string;
	url?: string;
	state?: PrState;
	isDraft?: boolean;
	reviewDecision?: string | null;
	createdAt?: string;
	updatedAt?: string;
	headRefName?: string | null;
	comments?: { totalCount?: number };
	reviewThreads?: { nodes?: Array<{ isResolved?: boolean }> };
	repository?: { nameWithOwner?: string };
	commits?: { nodes?: Array<{ commit?: { statusCheckRollup?: { state?: string } | null } }> };
};

const RECENT_DAYS = 14; // one sprint

/**
 * Section 1 — my authored PRs, capped at PR_FETCH_LIMIT most-recently-updated (single GraphQL call,
 * no REST N+1). Shows every OPEN PR plus anything merged/closed updated within the last RECENT_DAYS
 * — a "what's in flight + just landed" view, like the old PR dashboard's date range. The linked
 * Jira ticket key is surfaced as a column/cross-link but no longer gates what is shown.
 */
export async function getMyPrs(): Promise<MyPrsResult> {
	assertGithubConfig();

	const q = `is:pr author:${GITHUB_LOGIN} sort:updated-desc`;
	const data = await githubGraphQL<{ search: { issueCount: number; nodes: GraphQLPrNode[] } }>(
		MY_PRS_QUERY,
		{ q, first: PR_FETCH_LIMIT }
	);

	const all: PrItem[] = (data.search.nodes ?? [])
		.filter((n): n is GraphQLPrNode & { number: number } => typeof n?.number === 'number')
		.map((n) => {
			const branch = n.headRefName ?? null;
			const title = n.title ?? '';
			const rollup = n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null;
			return {
				number: n.number,
				title,
				url: n.url ?? '',
				state: (n.state ?? 'OPEN') as PrState,
				repo: n.repository?.nameWithOwner ?? '',
				branch,
				comments: n.comments?.totalCount ?? 0,
				ticketKey: parseTicketKey(branch, title),
				ciState: rollup as CiState,
				reviewDecision: n.reviewDecision ?? null,
				unresolved: (n.reviewThreads?.nodes ?? []).filter((t) => t && t.isResolved === false).length,
				isDraft: n.isDraft ?? false,
				createdAt: n.createdAt ?? '',
				updatedAt: n.updatedAt ?? ''
			};
		});

	const cutoff = Date.now() - RECENT_DAYS * 86_400_000;
	const prs = all.filter(
		(pr) => pr.state === 'OPEN' || (pr.updatedAt ? new Date(pr.updatedAt).getTime() >= cutoff : false)
	);

	return {
		prs,
		totalMatches: data.search.issueCount ?? all.length,
		limit: PR_FETCH_LIMIT,
		capped: (data.search.issueCount ?? 0) > PR_FETCH_LIMIT,
		recentDays: RECENT_DAYS
	};
}

/** Shared REST search for open PRs in a given role (review-requested / assignee). */
async function searchOpenPrs(qualifier: string, createdSinceDays?: number): Promise<ReviewItem[]> {
	// Optionally gate to PRs opened within the last N days (one sprint) — keeps the queue to
	// what's actually current rather than stale requests. `created` (not `updated`) on purpose:
	// an updated-gate would resurface old PRs on any comment/push, defeating the noise cut.
	const since =
		createdSinceDays != null
			? ` created:>=${new Date(Date.now() - createdSinceDays * 86_400_000).toISOString().slice(0, 10)}`
			: '';
	const q = `is:pr is:open ${qualifier}:${GITHUB_LOGIN}${since}`;
	const url = `https://api.github.com/search/issues?q=${encodeURIComponent(q)}&advanced_search=true&per_page=50`;
	const res = await fetch(url, { headers: restHeaders() });
	if (!res.ok) throw new Error(`GitHub search ${res.status}: ${await res.text()}`);

	const json = (await res.json()) as { items?: Array<Record<string, unknown>> };
	return (json.items ?? []).map((it) => {
		const htmlUrl = String(it.html_url ?? '');
		const user = it.user as { login?: string } | undefined;
		return {
			number: Number(it.number ?? 0),
			title: String(it.title ?? ''),
			url: htmlUrl,
			repo: repoFromHtmlUrl(htmlUrl),
			comments: Number(it.comments ?? 0),
			author: String(user?.login ?? '')
		};
	});
}

/** Section 2 — open PRs that have requested my review, opened within the last sprint. */
export async function getReviewRequests(): Promise<ReviewItem[]> {
	assertGithubConfig();
	return searchOpenPrs('review-requested', RECENT_DAYS);
}

/** Open PRs assigned to me (may be authored by others). */
export async function getAssignedPrs(): Promise<ReviewItem[]> {
	assertGithubConfig();
	return searchOpenPrs('assignee');
}
