# Shifty — project memory

Read PLAN.md first: it holds the full discussion so far (Paper research, architecture,
build order, status). Keep the "Status" checklist in PLAN.md updated as work progresses.

Decisions already made (don't re-litigate):
- No API connection and no MCP. The AI is the user's own CLI agent (Claude Code, Codex,
  etc.) running in an embedded terminal sidebar, like VS Code.
- Design files (HTML with inline flex styles + tokens.css) in the project folder are the
  source of truth; the app watches and renders them.
- Minimise AI token usage: deterministic work belongs in app code or the `canvas` CLI.
- The app is named Shifty (renamed from the placeholder "driftcanvas" on 2026-11-29; the repo folder keeps the old name).

Releases:
- Whenever work is merged into `main`, the next step is always to publish a new release, so the
  merged work reaches users (apps only update from published releases). Prepare it right away:
  CHANGELOG.md entry (What's new shows it), version bump in package.json/package-lock.json, tag
  `vX.Y.Z` (the Release workflow builds a draft), release notes, publish, then mark it done in
  PLAN.md. As always, show the commit/tag/push plan and wait for approval before running it.

Next task: see the Status checklist in PLAN.md (open items are listed there).
