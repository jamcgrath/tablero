import { JIRA_API_TOKEN, JIRA_EMAIL, JIRA_SITE, isPlaceholder } from './config';
import { folderHasNotes } from './notes';

export type JiraTicket = {
	key: string;
	summary: string;
	statusName: string;
	statusCategory: string;
	projectKey: string;
	projectName: string;
	updated: string;
	url: string;
	hasNotes: boolean;
};

type JiraIssue = {
	key?: string;
	fields?: {
		summary?: string;
		updated?: string;
		status?: { name?: string; statusCategory?: { key?: string } };
		project?: { key?: string; name?: string };
	};
};

type JiraSearchResponse = {
	issues?: JiraIssue[];
	nextPageToken?: string;
};

const JQL = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';
const FIELDS = ['summary', 'status', 'updated', 'project'];

function assertJiraConfig(): void {
	if (!JIRA_API_TOKEN) throw new Error('JIRA_API_TOKEN is not set — add it to dashboard/.env.');
	if (isPlaceholder(JIRA_SITE)) throw new Error('JIRA_SITE is not set — add it to dashboard/.env.');
}

/**
 * Section 4 — my not-Done Jira tickets, newest first. Uses the current POST /rest/api/3/search/jql
 * endpoint (the legacy /rest/api/3/search is removed) with Basic auth and an explicit fields array.
 * Paginates via nextPageToken so the returned keys form a complete not-Done set for section 1.
 */
export async function getJiraTickets(): Promise<JiraTicket[]> {
	assertJiraConfig();

	const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
	const endpoint = `https://${JIRA_SITE}/rest/api/3/search/jql`;
	const browseBase = `https://${JIRA_SITE}/browse`;

	const issues: JiraIssue[] = [];
	let nextPageToken: string | undefined;

	do {
		const body: Record<string, unknown> = { jql: JQL, fields: FIELDS, maxResults: 100 };
		if (nextPageToken) body.nextPageToken = nextPageToken;

		const res = await fetch(endpoint, {
			method: 'POST',
			headers: {
				Authorization: `Basic ${auth}`,
				'Content-Type': 'application/json',
				Accept: 'application/json'
			},
			body: JSON.stringify(body)
		});
		if (!res.ok) throw new Error(`Jira search ${res.status}: ${await res.text()}`);

		const json = (await res.json()) as JiraSearchResponse;
		issues.push(...(json.issues ?? []));
		nextPageToken = json.nextPageToken;
	} while (nextPageToken);

	return issues
		.filter((it): it is JiraIssue & { key: string } => typeof it.key === 'string')
		.map((it) => ({
			key: it.key,
			summary: it.fields?.summary ?? '',
			statusName: it.fields?.status?.name ?? '',
			statusCategory: it.fields?.status?.statusCategory?.key ?? '',
			projectKey: it.fields?.project?.key ?? '',
			projectName: it.fields?.project?.name ?? '',
			updated: it.fields?.updated ?? '',
			url: `${browseBase}/${it.key}`,
			hasNotes: folderHasNotes(it.key)
		}));
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Best-effort Atlassian Document Format → Markdown. Common nodes convert; unknowns recurse to text. */
function adfToMarkdown(node: any): string {
	if (!node) return '';
	const kids = (n: any): string => (n.content ?? []).map(adfToMarkdown).join('');
	switch (node.type) {
		case 'doc':
			return kids(node);
		case 'paragraph':
			return kids(node).trim() + '\n\n';
		case 'text': {
			let t: string = node.text ?? '';
			for (const m of node.marks ?? []) {
				if (m.type === 'strong') t = `**${t}**`;
				else if (m.type === 'em') t = `_${t}_`;
				else if (m.type === 'code') t = '`' + t + '`';
				else if (m.type === 'strike') t = `~~${t}~~`;
				else if (m.type === 'link') t = `[${t}](${m.attrs?.href ?? ''})`;
			}
			return t;
		}
		case 'hardBreak':
			return '\n';
		case 'heading':
			return '#'.repeat(node.attrs?.level ?? 1) + ' ' + kids(node).trim() + '\n\n';
		case 'bulletList':
			return (node.content ?? []).map((li: any) => '- ' + adfToMarkdown(li).trim()).join('\n') + '\n\n';
		case 'orderedList':
			return (node.content ?? []).map((li: any, i: number) => `${i + 1}. ` + adfToMarkdown(li).trim()).join('\n') + '\n\n';
		case 'listItem':
			return kids(node).trim();
		case 'codeBlock':
			return '```\n' + kids(node) + '\n```\n\n';
		case 'blockquote':
			return kids(node).trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
		case 'rule':
			return '---\n\n';
		case 'mention':
			return node.attrs?.text ?? '@user';
		case 'emoji':
			return node.attrs?.text ?? node.attrs?.shortName ?? '';
		case 'inlineCard':
			return node.attrs?.url ?? '';
		default:
			return kids(node);
	}
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export type TicketDetail = { summary: string; statusName: string; description: string };

/** Fetch one ticket's summary/status and its description converted to Markdown. */
export async function getTicketDetail(key: string): Promise<TicketDetail> {
	assertJiraConfig();
	const auth = Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');
	const endpoint = `https://${JIRA_SITE}/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status,description`;
	const res = await fetch(endpoint, {
		headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' }
	});
	if (!res.ok) throw new Error(`Jira issue ${res.status}: ${await res.text()}`);

	const json = (await res.json()) as {
		fields?: { summary?: string; status?: { name?: string }; description?: unknown };
	};
	const f = json.fields ?? {};
	const md = f.description ? adfToMarkdown(f.description).trim() : '';
	// Demote the description's own headings one level so they nest under the note's "## Description".
	const description = md.replace(/^(#{1,5}) /gm, '#$1 ');
	return {
		summary: f.summary ?? '',
		statusName: f.status?.name ?? '',
		description
	};
}
