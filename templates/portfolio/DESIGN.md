# Design brief

## Product
The website of Terral, a fictional two-person architecture studio in Évora, Portugal (Inês Abreu and
Tomás Vidal) that builds houses, wineries and small public rooms from rammed earth, lime and shade.
The site has one job: show the buildings beautifully, then get a landowner to write in or book a site
visit. Replace the studio, people and projects with your own; keep the structure.

## Feeling
Slow, warm, sure of itself. Like a well-printed architecture monograph left open on a table in late
afternoon light. Quiet interface, loud photographs.

## Principles
- The work is the colour. The interface is lime-washed paper and earth-brown ink; photographs carry
  every other hue. Never tint panels to echo a photo.
- Say one thing per section in a big serif sentence, then explain it in small sans text. Scale does the
  work, not bold weights.
- Proof is specific: numbers with units and dates (23° inside on a 44° day, 62 cm walls, 0 air
  conditioners), a real-sounding client quote, a ruled credits list. No logo walls, no skill bars.
- Uneven is intentional: the desktop work gallery is a hanging arrangement of different widths and
  staggered tops, with empty space left on purpose.
- Every section ends near an action: View the project, Start a project, Book a site visit, the email.

## Do / don't
- Do: square photo edges, 1px ink rules above sections and captions, `(01)` index labels in the accent
  colour, small uppercase wide-set labels (Archivo at 125% width, 0.08em tracking).
- Do: write like the studio talks: we/you, short concrete sentences, place names, seasons, numbers.
- Don't: round photos or cards, add shadows to content, centre everything, or use more than one accent.
- Don't: use stock-style "Hi, I'm X" heroes, icon feature grids, or the accent for large areas (it is for
  index numbers, one standout figure and the availability dot).

## Decisions
- Frames: `Home — Desktop` (1440), `Home — Mobile` (393), `Case study` (1440). Page gutter 40px desktop,
  20px mobile. Section rhythm 128px desktop, 64px mobile. Left label column 300px on desktop, text
  starts at 340px.
- Type: Instrument Serif (display, statements, titles, numbers, italic for the client quote) and Archivo
  variable (text, labels, step numerals; `font-stretch: var(--stretch-wide)` for labels). Both SIL Open
  Font License 1.1, bundled in `assets/fonts/`. Hero 188px/0.9, tracking -0.035em; body 16px/1.55.
- Component: `project-card` (photo, ruled caption with number, serif title, meta line, arrow). Instances
  override `style:width` on the root, `style:height` on Photo frame, `attr:src attr:alt` on Photo and
  `text` on Number, Title and Meta. Cards link to the case study with `dissolve`.
- Images: six photographs in one art direction (medium-format film look, low sun, ochre earth, lime-white,
  no people, no text): `eira-exterior` (hero, case study lead), `eira-courtyard`, `eira-interior`,
  `adega`, `banhos`, `biblioteca`. Photos over text get the `--scrim-photo` gradient.
- Shader: `light-rays` on the contact invitation (home and case study), colours
  `#1d140e, #d9874f, #2b1a10, #f4cf9f`, speed 0.4: warm light rising through a dark room, the studio's
  "slow light". The layer's CSS background `--fallback-light-rays` approximates it. Keep text off the
  bottom-centre where the rays are brightest; the footer sits on solid `--color-shade` below it.
- Links: hero caption and cards → case study (dissolve); case study "All work" → back; wordmark and Work
  → home.
