# Design brief

## Product
Turndown: revenue and operations software for small independent hotel groups. The sample
workspace is Casa Cal Hotels, six boutique hotels in Portugal (184 rooms). The people using it are
a revenue lead and front-desk managers who open it every morning to answer three questions: how
full are we, are we priced right, and who is arriving today. All names, hotels and figures are
fictional; replace them with your own.

## Feeling
Calm, warm and exact, like a well-run small hotel. Limestone neutrals and ink type for the work,
a serif for the moments that matter (greetings, headline numbers, guest names), real photography
of the hotels and guests so it never feels like a spreadsheet.

## Principles
- Numbers answer a question. Every figure has a comparison (vs. same time last year, pace, due).
- Dense where people scan (tables, folio, room timeline: 44–56 px rows, 13 px text), airy in
  headers and cards.
- One accent at a time. Azulejo blue (`--color-accent`) for data, selection and focus; terracotta
  (`--color-clay`) only for the workspace mark, returning guests and notes. Primary actions are ink.
- Status is always a word plus a colour (`On pace`, `€184 due`, `Checked in`), never colour alone.
- Show the next action next to the problem: the pace warning links to the rate suggestion, a row
  with a balance has a payment action.

## Do / don't
- Do: tabular numbers (`font-variant-numeric: tabular-nums`) in every table and metric.
- Do: sentence case, short specific copy ("27–30 December is 22% behind last year").
- Do: use the hotel thumbnails and guest portraits; fall back to tinted initials for guests without
  a photo.
- Don't: introduce new colours for charts; use `--color-chart-1…5` in that order and
  `--color-chart-compare` / ink for last year.
- Don't: use gradients or shaders on data cards. The deep blue shader is reserved for suggestions
  (one per screen at most).
- Don't: use indigo, purple, or pure black/white.

## Decisions
- Frames are 1440 wide (desktop web app), as tall as their content. Sidebar 248 px, main content
  padded 24/32 px, cards 12 px radius with a 1 px `--color-line` border and almost no shadow.
- Type: Geist (SIL Open Font License) for interface text, Instrument Serif (SIL Open Font License)
  for page titles, stat values, guest names and quotes. Both bundled in `assets/fonts/`.
  Scale: 11/12/13/14/16/20/26/34/44 px (`--text-*`).
- Components: `sidebar` (workspace switcher, search, navigation, hotel list, account; the active
  item is set per frame through `data-override` on the nav item's background, colour and shadow)
  and `stat-card` (label, period, serif value, sparkline, delta and comparison are overridable;
  sparkline paths use `attr:d`).
- Charts are plain HTML/SVG: bars are flex columns with pixel heights, last year is a 2 px ink
  tick on each bar, Fri/Sat nights get a `--color-chart-weekend` band, hover tooltips use
  `--shadow-pop`.
- Shader: the rate suggestion card on Overview uses the `waves` preset in deep azulejo blues
  (`#0f2240, #2456a6, #5b8fd0`) with a matching CSS gradient as fallback. White text only.
- Images: `casa-salina.jpg` (hero, stay card), `thumb-*.jpg` (hotel thumbnails, 176 px),
  `guest-*.jpg` (portraits, 192 px), `map-comporta.jpg` (map tile with an HTML pin on top).
  All are generated, warm late-afternoon light, no text in the image.
- Prototype: the sidebar links Overview and Reservations; hotel rows and "View all" open
  Reservations; arrival and reservation rows open the reservation detail; its back arrow returns.
