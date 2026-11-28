<!-- driftcanvas:start (managed by driftcanvas; edits inside are overwritten) -->
## Driftcanvas design project

The user sees this folder live on a design canvas next to your terminal. Every
`design/*.html` file is one artboard; saving a file updates the canvas instantly.

### Files
- `design/<page>/<NN-name>.html` — one artboard per file, a complete HTML document. Each
  subfolder of `design/` is a page (e.g. `design/onboarding/`); files directly in `design/`
  are "Page 1". Artboards are laid out left to right by file name, so prefix numbers
  (`01-home.html`, `02-pricing.html`).
- `tokens.css` — the design system as CSS variables. Every artboard links it
  (`../tokens.css` from `design/`, `../../tokens.css` from a page folder).
- Images/fonts: put them in `assets/` and reference them relatively (`../assets/x.png`).

### Artboard template
```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="artboard" content="1440x900" /> <!-- canvas size: 1440x900 desktop, 390x844 mobile -->
    <title>Home — Desktop</title>              <!-- label shown on the canvas -->
    <link rel="stylesheet" href="../tokens.css" />
  </head>
  <body>
    <div layer-name="Page" style="display: flex; flex-direction: column; height: 100%;">…</div>
  </body>
</html>
```

### Rules
- Inline styles only, flexbox layout (`display: flex`, `gap`, `padding`). No margins, grid,
  tables, or `<style>` blocks. Name meaningful elements with `layer-name="…"`.
- Use `var(--token)` from tokens.css for colors, type, spacing and radius. Add new tokens
  to tokens.css instead of hard-coding values; change a token to restyle every artboard.
- Icons as inline `<svg>`. No JavaScript, frameworks or external CDNs.
- Write a whole screen in one file write; make later changes as small edits.
- Don't screenshot or re-read files just to check the result — the user sees it live.

### Selection
- "this", "selected", "here" = what the user selected on the canvas. Read
  `.canvas/selection.json` (file, CSS selector from `<body>`, layer path, HTML snippet)
  and edit that element in that file. No file means nothing is selected.

### Design research
- Before designing a new screen or visual direction, research references first: use the
  `refero-design` skill / Refero MCP tools when available. Don't design from generic taste.
- tokens.css starts as a neutral placeholder; replace its values once a direction is chosen.
<!-- driftcanvas:end -->
