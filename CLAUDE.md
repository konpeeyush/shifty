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

Next task: see the Status checklist in PLAN.md (open items are listed there).
