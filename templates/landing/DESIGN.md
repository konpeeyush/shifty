# Design brief

## Product
Aube is a fictional bedside sunrise clock ($149): a small fabric-and-oak cylinder with a frosted glass "sun" that brightens over 30 minutes before your alarm. No screen, no subscription, no app needed. The landing page has one job: make a visitor get the idea in a few seconds (light wakes you, not noise; your phone can leave the bedroom) and order.

Screens: `Home — Desktop` (1440), `Home — Mobile` (393), `Shop — Desktop` (1440, product page with the finish picker and specs).

## Feeling
Calm, warm, a little dry-witted. The page is a sunrise: it starts at night (warm near-black), passes through one glowing dawn band, and ends in daylight (oat and paper), then drops back to night for the footer. Quiet editorial photography does the selling; the interface stays out of the way.

## Principles
- The light is the only accent. `--color-ember` is for actions and for the glow itself; never for decoration or headlines.
- Photographs carry the story; the type stays light (Newsreader 300) and gets out of the way.
- Say specific things: minutes, lux, kelvin, night numbers, real objections ("night 99"). No vague benefit lists.
- Day sections are flat and ruled (1px `--color-line`), not stacked cards with heavy shadows.
- Each section makes one point: why light, the sunrise, the object, the phone, the proof, the finishes.

## Do / don't
- Do keep headlines in sentence case, Newsreader 300, tight tracking (`--tracking-display`). A muted second sentence in the same paragraph is the way to add emphasis (see "Why light").
- Do use small uppercase labels (`--text-micro`, `--tracking-caps`) above section titles.
- Do keep buttons as pills: ember filled for the main action, a hairline outline for the second.
- Don't add new accent colours, gradients or icon-tile feature grids. Don't use bold display type.
- Don't use real brands, press logos or real people. Reviews are fictional owners with a night number.
- Don't put text straight onto bright photos; use the dark side of the image or a scrim.

## Decisions
- **Type:** Newsreader (variable, opsz + wght 300–600) for display and numbers; Hanken Grotesk (400–600) for UI and body. Both SIL Open Font License 1.1, bundled in `assets/fonts/`, exposed as `--font-display` and `--font-sans`. Desktop hero 88px, section titles 48–64px; mobile hero 46px, titles 34–40px.
- **Colour:** night `#14100d`, oat `#f3ece2`, paper `#faf7f2`, ink `#1d1712`, ember `#f2662b`. Sunrise stages have their own tokens (`--color-k1800` … `--color-k4000`); use them only for the timeline.
- **Layout:** 1312px content column, 64px page gutters (20px on mobile), 96–128px between sections. Fluid widths, no fixed page widths.
- **Components:** `site-nav` (desktop nav, on a night background), `site-footer` (desktop), `finish-card` (photo, finish name, materials, price; overrides: image `src`/`alt`, name, materials), `review-card` (overrides: night, quote, initials, name, detail). Mobile uses its own nav and footer.
- **Shader:** `light-rays` in the "30-minute sunrise" band on both Home frames, colours `#2a120a, #ff7a3d, #3a1408, #ffe2b8`, speed 0.5: rays rise from the bottom like a sun over the horizon. The timeline sits on a dark glass panel so text stays readable. The CSS radial gradient behind it is the fallback.
- **Images:** all from one art direction (warm film-like product photography, oat linen, raw oak, terracotta, no text). `hero.jpg` (night bedroom, dark left for the headline), `product.jpg` (studio, used for the annotated callouts and the shop gallery), `finish-*.jpg` (same studio shot per finish), `phone.jpg` (phone tucked into a dish in the hall), `detail.jpg` (hand tapping the oak top), `morning.jpg` (sunrise bedroom). New images should match: warm, quiet, product always the same squat fabric cylinder with an oak top and round glowing face.
- **Prototype links:** nav Shop/Specs, every Order button and the finish cards open `Shop — Desktop`; the wordmark goes home; the shop breadcrumb goes back.
