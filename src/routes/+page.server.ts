import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getMyPrs, getReviewRequests, getAssignedPrs } from '$lib/server/github';
import { getJiraTickets, getTicketDetail } from '$lib/server/jira';
import { getLocalBranches } from '$lib/server/git';
import { ensureNote, openNotesFolder, openTodoFile, TICKET_KEY_RE } from '$lib/server/notes';
import { JIRA_SITE } from '$lib/server/config';

type Section<T> = { ok: true; data: T } | { ok: false; error: string };

function settle<T>(result: PromiseSettledResult<T>): Section<T> {
	if (result.status === 'fulfilled') return { ok: true, data: result.value };
	const reason = result.reason;
	return { ok: false, error: reason instanceof Error ? reason.message : String(reason) };
}

export const load: PageServerLoad = async () => {
	// Each source loads independently — a failure in one shows inline without blocking the rest.
	// The PR section surfaces each PR's Jira ticket key as a cross-link, but no longer depends on
	// the Jira load to decide what to show.
	const [prs, reviews, assigned, branches, jira] = await Promise.allSettled([
		getMyPrs(),
		getReviewRequests(),
		getAssignedPrs(),
		getLocalBranches(),
		getJiraTickets()
	]);

	return {
		prs: settle(prs),
		reviews: settle(reviews),
		assigned: settle(assigned),
		branches: settle(branches),
		jira: settle(jira),
		lastUpdated: new Date().toISOString()
	};
};

export const actions: Actions = {
	openNotes: async ({ request }) => {
		const form = await request.formData();
		const key = String(form.get('key') ?? '');
		if (!TICKET_KEY_RE.test(key)) {
			return fail(400, { ok: false, message: `Invalid ticket key: ${key}` });
		}
		try {
			const today = new Date().toISOString().slice(0, 10);
			const { created } = await ensureNote(key, async () => {
				const detail = await getTicketDetail(key);
				return {
					summary: detail.summary,
					status: detail.statusName,
					description: detail.description,
					url: `https://${JIRA_SITE}/browse/${key}`,
					created: today,
					project: key.split('-')[0]
				};
			});
			await openNotesFolder(key);
			return { ok: true, key, created };
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return fail(500, { ok: false, key, message });
		}
	},

	openTodo: async () => {
		try {
			await openTodoFile();
			return { ok: true };
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return fail(500, { ok: false, message });
		}
	}
};
