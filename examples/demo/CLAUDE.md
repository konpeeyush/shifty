<!-- driftcanvas:start (managed by driftcanvas; edits inside are overwritten) -->
## Driftcanvas design project

The user sees every `design/**/*.html` file live as a frame on a canvas next to this terminal;
saved changes appear instantly.

- Work cheaply: don't screenshot, run servers or builds, or re-read a file to check your edit.
- "this" / "selected" / "here" = `.canvas/selection.json` (file, CSS selector, HTML snippet).
  Read it first and edit only that element.
- Before your first new screen in a session, read `.canvas/agent-guide.md` (conventions,
  template, tips) and `DESIGN.md`. Don't re-read them for small edits.
- Change existing files with small targeted edits; write a new screen in one write.
- Use `var(--…)` from `tokens.css`; to restyle everything, change a token, not every file.
- Don't edit `.canvas/` or this block; the app manages them.
- Reply in a line or two: what changed, in which frame.
<!-- driftcanvas:end -->
