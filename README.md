# Tablero

**El Tablero de Trabajo** — a personal _"what needs me right now?"_ developer dashboard.

A single-screen SvelteKit app that brings in-flight pull requests, review requests, local
branches, and open Jira tickets into one view — so the day's real work is visible without
hunting through five browser tabs.

## What it shows

- **Open PRs you've authored** — with CI status, review decision, and unresolved-thread counts.
- **Awaiting your review** — PRs that have requested your review, scoped to the current sprint.
- **Assigned to you** — PRs assigned to you but authored by others.
- **Local work** — git branches and worktrees across your cloned repos, matched up to their PRs.
- **Your Jira tickets** — open issues, each with a one-click "open this ticket's notes folder in
  your editor" action that scaffolds a markdown note from a template.

## Stack

[SvelteKit](https://svelte.dev/docs/kit) (Svelte 5 runes) · TypeScript · Tailwind CSS v4 ·
GitHub REST + GraphQL · Jira Cloud REST. Single-user, runs locally.

## Run it

```sh
pnpm install
cp .env.example .env   # then fill in your tokens + details
pnpm dev               # http://localhost:6284
```

## Configuration

All config — secrets and personal details — lives in `.env` (gitignored). See
[`.env.example`](.env.example) for the full annotated list:

| Variable | What it is |
| --- | --- |
| `GITHUB_TOKEN` | Fine-grained, read-only GitHub PAT |
| `GITHUB_LOGIN` | Your GitHub username (the handle, not an email) |
| `JIRA_SITE` | Jira Cloud host, e.g. `your-team.atlassian.net` |
| `JIRA_EMAIL` / `JIRA_API_TOKEN` | Jira Basic-auth credentials |
| `REPOS_DIR` | Parent dir(s) whose child git repos are scanned for local work |
| `NOTES_DIR` | Where per-ticket notes live (defaults to `<app dir>/Notes`) |
| `NOTES_EDITOR` / `NOTES_OPEN_CMD` | App/command used to open a ticket's notes folder |

## License

[MIT](LICENSE) © 2026 James McGrath
