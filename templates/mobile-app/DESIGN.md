# Design brief

## Product
Kaamos (placeholder: rename freely) books small off-grid cabins in Lapland and Arctic Norway, picked
for dark skies. Every listing shows its aurora odds and dark-sky rating; extras like an "aurora wake-up"
bell make the night the product. People browse in the evening, book a long weekend, then use the app
to get there.

## Feeling
Quiet, warm, a little nocturnal. Snow-paper screens with night-ink type, one lantern-amber accent for
the thing you can do next, and aurora green only where the sky is involved.

## Principles
- The photo sells, the UI gets out of the way: big rounded photos, thin chrome, one primary button per screen.
- Sky data is the signature: aurora odds, Kp index, dark-sky rating. Always shown in aurora green with a small glowing dot.
- Lantern amber (`--color-lantern`) means "the next step" (Find a cabin, Reserve, Pay, View trip). Don't use it for decoration.
- Copy is short, specific and local: real-sounding times, places and amounts ("Bus 160 to Gryllefjord, 09:30").
- iOS conventions: large titles, 44 pt touch targets, sheets with 30 px top radius, floating glass tab bar, back chevron top-left.

## Do / don't
- Do: snow `--color-bg` backgrounds, white cards with `--shadow-card`, night (`--color-night*`) for dark moments (welcome, booked, sky cards).
- Do: Instrument Serif for titles and names (28 px and up), the system font (SF Pro) for everything else.
- Don't: use green for buttons or success outside sky data; don't add a second accent colour.
- Don't: put text on photos without a scrim; don't show people's faces (hosts get initials avatars).

## Decisions
- Frames: iPhone 393 × 852, status bar and home indicator drawn in. Content that scrolls runs under the
  tab bar with a fade (`Tab bar fade`). Explore is taller (393 × 1278) and scrolls in Present; its tab
  bar, fade and home indicator have `data-fixed="bottom"` so they stay put.
- Type: Instrument Serif (regular + italic, SIL Open Font License, bundled in assets/fonts) as `--font-display`;
  system UI font as `--font-sans`. Caps labels use `--tracking-caps`.
- Components: `status-bar` (override `style:color` on the root for white-on-photo), `tab-bar` (3 tabs; the
  active tab overrides `style:color` and `style:background`), `cabin-card` (override `attr:src`/`attr:alt` on
  Image, `text` on Odds/Name/Rating/Place/Price, `style:width` on the root and `style:height` on Photo for
  grids, `attr:fill` on Heart icon to show it saved).
- Shader: `aurora` preset with `#062a22, #0a1213, #46e0a4, #0d1b2e` on the welcome screen (full bleed, the
  cabin photo masked in from below), the "Tonight" card on Explore and the Booked screen. Each has a CSS
  gradient fallback with the same colours.
- Images (assets/): Codex-generated film-style photos of Nordic winter cabins at blue hour or polar night,
  no people, no text. welcome, kvitbu (hero cabin), interior, sauna, lakeside, fell.
- Prototype (Present mode; the flow "Book a cabin" starts on 00-splash):
  - 00-splash → 01-welcome by itself after 1.6 s (`data-trigger="delay"`), Smart Animate: the
    wordmark flies from the centre to its place on Welcome (same layer-name "Wordmark" in both).
  - 01-welcome "Find a cabin" and "Skip" → 02-explore (dissolve)
  - 02-explore "Darkest skies this month" rows → 03-cabin (push)
  - 02-explore Kvitbu card → 03-cabin with Smart Animate: the card's "Kvitbu photo" grows into the
    cabin's gallery (same layer-name). The other cards and the "Tonight" card push from the right.
  - 03-cabin back → back (reverses the animation); "Reserve" → 04-checkout (push); the dates under
    the price open 08-dates as a bottom sheet (`data-open="overlay" data-position="bottom"`).
  - 08-dates (sheet, 393 × 560) "Keep 12–15 Jan" and × → close the sheet (`data-link="close"`)
  - 04-checkout back → back; "Pay €621" → 05-booked (dissolve)
  - 05-booked "View trip" → 06-trips (push); "Back to Explore" and close (×) → 02-explore (dissolve)
  - 06-trips trip card → 03-cabin (push)
  - 07-saved "Your Kvitbu dates" banner and all four cabin cards → 03-cabin (push)
  - Tab bar (02, 06, 07): Explore → 02-explore, Saved → 07-saved, Trips → 06-trips (instant)
  - Smart Animate matches layers by layer-name: give the element the same unique name in both frames.
