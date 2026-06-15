import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { NOTES_BASE, NOTES_EDITOR, NOTES_OPEN_CMD, TEMPLATE_PATH } from './config';

const execFileP = promisify(execFile);

/** Ticket keys look like ABC-123. Validate before using a key in any filesystem path. */
export const TICKET_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;

export function ticketDir(key: string): string {
	return path.join(NOTES_BASE, key);
}

/** True if Notes/<KEY>/ exists and holds at least one non-dotfile entry. Drives the button label. */
export function folderHasNotes(key: string): boolean {
	try {
		return fs.readdirSync(ticketDir(key)).some((entry) => !entry.startsWith('.'));
	} catch {
		return false; // directory does not exist yet
	}
}

/** Ticket details used to seed a new note. */
export type NoteContext = {
	summary: string;
	status: string;
	description: string;
	url: string;
	created: string;
	project: string;
};

/** YAML-safe single-line value for the front-matter title. */
function yamlSafe(s: string): string {
	return s.replace(/"/g, "'").replace(/\s+/g, ' ').trim();
}

function fillTemplate(tpl: string, key: string, ctx: NoteContext): string {
	const subs: Record<string, string> = {
		key,
		summary: yamlSafe(ctx.summary),
		project: ctx.project,
		status: ctx.status,
		created: ctx.created,
		url: ctx.url,
		description: ctx.description || '_No description._'
	};
	return tpl.replace(/\{\{(\w+)\}\}/g, (_, name: string) => subs[name] ?? '');
}

function fallbackNote(key: string, ctx: NoteContext): string {
	return (
		`---\ntitle: "${yamlSafe(ctx.summary)}"\nticket: ${key}\n` +
		`created: ${ctx.created}\nurl: ${ctx.url}\n---\n\n` +
		`## Description\n\n${ctx.description || '_No description._'}\n\n## Notes\n\n- \n`
	);
}

/**
 * Ensure Notes/<KEY>/<KEY>.md exists, seeding it from the template with the ticket's details
 * (front-matter + description as the first section). `getContext` is awaited only when the note
 * is actually missing, so opening an existing note costs no extra Jira call. Never overwrites.
 */
export async function ensureNote(
	key: string,
	getContext: () => Promise<NoteContext>
): Promise<{ created: boolean }> {
	if (!TICKET_KEY_RE.test(key)) {
		throw new Error(`Refusing to act on suspicious ticket key: ${JSON.stringify(key)}`);
	}
	const dir = ticketDir(key);
	const primary = path.join(dir, `${key}.md`);

	try {
		await fsp.access(primary);
		return { created: false }; // already exists — leave it untouched
	} catch {
		// not present — fall through to create
	}

	const ctx = await getContext();
	await fsp.mkdir(dir, { recursive: true });

	let body: string;
	try {
		body = fillTemplate(await fsp.readFile(TEMPLATE_PATH, 'utf8'), key, ctx);
	} catch {
		body = fallbackNote(key, ctx);
	}

	try {
		await fsp.writeFile(primary, body, { flag: 'wx' }); // wx → fail if it appeared meanwhile
		return { created: true };
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'EEXIST') return { created: false };
		throw err;
	}
}

/**
 * Open a file or directory in a notes editor / file manager, cross-platform:
 *   • NOTES_OPEN_CMD set → `<cmd> <target>` on any OS (e.g. `code`, `typora`).
 *   • macOS → `open -a NOTES_EDITOR`, falling back to the default app / Finder.
 *   • Windows → Explorer; Linux/other → xdg-open (default file manager).
 * So it still works when shared with a teammate on Windows/Linux or without a dedicated editor.
 */
async function openPath(target: string): Promise<void> {
	if (NOTES_OPEN_CMD) {
		await execFileP(NOTES_OPEN_CMD, [target]);
		return;
	}
	if (process.platform === 'darwin') {
		try {
			await execFileP('open', ['-a', NOTES_EDITOR, target]);
		} catch {
			await execFileP('open', [target]); // editor not found → default app / Finder
		}
		return;
	}
	if (process.platform === 'win32') {
		await execFileP('cmd', ['/c', 'start', '', target]); // open in Explorer / default app
		return;
	}
	await execFileP('xdg-open', [target]); // Linux / other → default handler
}

/** Open the ticket's notes directory in the configured editor / file manager. */
export async function openNotesFolder(key: string): Promise<void> {
	if (!TICKET_KEY_RE.test(key)) {
		throw new Error(`Refusing to open suspicious ticket key: ${JSON.stringify(key)}`);
	}
	await openPath(ticketDir(key));
}

/** A single freeform scratch list at the notes root — deliberately not a per-ticket note. */
export const TODO_PATH = path.join(NOTES_BASE, 'Todo.md');

/**
 * Open the root Todo.md, creating it (and the notes base dir) with a minimal scaffold on first
 * use so the editor opens a real, saved file rather than an empty unsaved buffer. Never overwrites.
 */
export async function openTodoFile(): Promise<void> {
	await fsp.mkdir(NOTES_BASE, { recursive: true });
	try {
		await fsp.writeFile(TODO_PATH, '# Todo\n\n- \n', { flag: 'wx' }); // wx → don't clobber an existing list
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
	}
	await openPath(TODO_PATH);
}
