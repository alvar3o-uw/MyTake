# MyTake

Instructions for coding agents in this repo. Only the exact commands and the gotchas.

## Commands

- **Everything:** `./check` (secret scan, lint, build, tests). One `PASS` or `FAIL` line per gate. Run it before each commit.
- **Lint:** `npm run lint`
- **Build:** `npm run build`
- **Tests:** `npm test`
- **Run locally:** `npm run dev`
- **AI app guide & proof clips:** `docs/app-guide.md` (offline test server, feature click paths, cross-screen checks, and proof-clip recipe; update when a screen or flow changes)

## Gotchas

None yet. Add one only after a mistake repeats.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
