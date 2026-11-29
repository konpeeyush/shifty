# Design brief

## Product
The marketing site for Shifty: a local-first design canvas where your own CLI agent (Claude Code,
Codex, Gemini CLI…) designs in a terminal beside the canvas. Visitors are designers and developers
who already use an agent; they should understand the idea in one screen and download.

## Feeling
Airy, confident, playful, editorial.

## Principles
- One idea per section: hero → agents → how it works → features → FAQ → closing CTA.
- Show the real product: screenshots of Shifty from `assets/`, never mock UIs.
- Say only what Shifty actually does (see the README); no invented stats or testimonials.
- Use the tokens in tokens.css; add a token instead of a one-off value.

## Do / don't
- Do: serif display headlines (Instrument Serif, tight tracking) over Inter body text.
- Do: big rounded sky panels for the hero and the closing CTA; white cards with soft shadows elsewhere.
- Do: borrow accent colours from the chameleon icon (lime, sun, tangerine, pink) sparingly.
- Don't: use more than one black card per section, or more than one accent tag colour.

## Decisions
- Layout reference: the Applio Framer template (sky hero, glass nav, pill section tags, bento cards).
- Fonts are bundled in `assets/fonts/` so frames render offline.
- Desktop frame 1440 wide, content column 1200; mobile frame 393 wide.
