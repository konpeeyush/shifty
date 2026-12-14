import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { ProjectStatus } from '../shared/types'
import { DESIGN_MD_TEMPLATE } from './design'
import { SHADER_PRESETS } from '../shared/shaders'

const PRESET_LIST = SHADER_PRESETS.map((p) => '`' + p.id + '` (' + p.colors.length + ')').join(', ')

/**
 * Step 3 — project generator. Deterministic, idempotent, never overwrites user content:
 * - tokens.css and design/ are created only if missing.
 * - CLAUDE.md / AGENTS.md get a managed block between markers; text outside it is untouched,
 *   and re-running replaces only the block (so later steps can update the rules).
 */

const START = '<!-- shifty:start (managed by Shifty; edits inside are overwritten) -->'
const END = '<!-- shifty:end -->'
// Blocks written before the rename; found so Update replaces them instead of adding a second block.
const LEGACY = ['<!-- driftcanvas:start (managed by driftcanvas; edits inside are overwritten) -->', '<!-- driftcanvas:end -->']

/** Start/end offsets of the managed block (current or legacy markers), or null. */
function findBlock(text: string): { s: number; e: number; current: boolean } | null {
  for (const [start, end] of [[START, END], LEGACY]) {
    const s = text.indexOf(start)
    const e = s === -1 ? -1 : text.indexOf(end, s)
    if (e !== -1) return { s, e: e + end.length, current: start === START }
  }
  return null
}
const RULE_FILES = ['CLAUDE.md', 'AGENTS.md']
const GUIDE = join('.canvas', 'agent-guide.md')

const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false
  )

/** 'none' | 'old' | 'current' — whether the file has the rules block and if it is up to date. */
async function blockState(p: string): Promise<'none' | 'old' | 'current'> {
  const text = await fs.readFile(p, 'utf8').catch(() => '')
  const b = findBlock(text)
  if (!b) return 'none'
  if (!b.current) return 'old'
  return text.slice(b.s + START.length, b.e - END.length).trim() === RULES_MD.trim() ? 'current' : 'old'
}

export async function projectStatus(root: string): Promise<ProjectStatus> {
  const [hasDesignDir, hasTokens, guide, ...rules] = await Promise.all([
    exists(join(root, 'design')),
    exists(join(root, 'tokens.css')),
    fs.readFile(join(root, GUIDE), 'utf8').catch(() => null),
    ...RULE_FILES.map((f) => blockState(join(root, f)))
  ])
  return {
    hasDesignDir,
    hasTokens,
    hasRules: rules.every((r) => r !== 'none'),
    rulesCurrent: rules.every((r) => r === 'current') && guide === AGENT_GUIDE
  }
}

/** Inserts or replaces the managed block, preserving everything else in the file. */
export function upsertBlock(existing: string | null, body: string): string {
  const block = `${START}\n${body.trim()}\n${END}`
  if (existing === null) return `${block}\n`
  const b = findBlock(existing)
  if (b) return existing.slice(0, b.s) + block + existing.slice(b.e)
  return `${existing.replace(/\s*$/, '')}\n\n${block}\n`
}

export async function scaffoldProject(root: string): Promise<string[]> {
  const written: string[] = []
  await fs.mkdir(join(root, 'design'), { recursive: true })

  const brief = join(root, 'DESIGN.md')
  if (!(await exists(brief))) {
    await fs.writeFile(brief, DESIGN_MD_TEMPLATE)
    written.push('DESIGN.md')
  }

  const tokens = join(root, 'tokens.css')
  if (!(await exists(tokens))) {
    await fs.writeFile(tokens, TOKENS_CSS)
    written.push('tokens.css')
  }

  for (const f of RULE_FILES) {
    const p = join(root, f)
    const before = await fs.readFile(p, 'utf8').catch(() => null)
    const after = upsertBlock(before, RULES_MD)
    if (after !== before) {
      await fs.writeFile(p, after)
      written.push(f)
    }
  }
  // The detailed guide the rules point to (read on demand, so it costs nothing per session).
  const guide = join(root, GUIDE)
  if ((await fs.readFile(guide, 'utf8').catch(() => null)) !== AGENT_GUIDE) {
    await fs.mkdir(join(root, '.canvas'), { recursive: true })
    await fs.writeFile(guide, AGENT_GUIDE)
    written.push(GUIDE)
  }
  return written
}

// Loaded into the agent's context EVERY session (CLAUDE.md / AGENTS.md), so it stays tiny.
// The details live in .canvas/agent-guide.md, which the agent reads only when it needs them.
export const RULES_MD = `
## Shifty design project

The user sees every \`design/**/*.html\` file live as a frame on a canvas next to this terminal;
saved changes appear instantly.

- Work cheaply: don't screenshot, run servers or builds, or re-read a file to check your edit.
- "this" / "selected" / "here" = \`.canvas/selection.json\` (file, CSS selector, HTML snippet;
  an \`items\` list when several are selected). Read it first and edit only those elements.
- "node n7k2" = the element with \`data-node="n7k2"\`: \`canvas node n7k2\` prints its file, layer
  path, tokens, CSS and HTML. Keep \`data-node\` attributes when you edit; don't add or copy them.
- Leave layers marked \`data-locked\` (and their contents) unchanged unless the user asks.
- Before your first new screen in a session, read \`.canvas/agent-guide.md\` (conventions,
  template, tips) and \`DESIGN.md\`. Don't re-read them for small edits.
- Change existing files with small targeted edits; write a new screen in one write.
- Use \`var(--…)\` from \`tokens.css\`; to restyle everything, change a token, not every file.
- Use existing components before building new ones: \`ls components/\`, then place one with
  \`<div data-component="<name>"></div>\` (placement styles only); the app fills it in. Edit
  \`components/<name>.html\` to change every instance.
- Icons: insert real ones with \`canvas icon <name>\` (find names with \`canvas icons <word>\`);
  never draw icon paths by hand.
- Fonts: use only the project's (the --font tokens in \`tokens.css\`); don't add new families or
  font links. The user adds fonts in the app.
- Don't edit \`.canvas/\` or this block; the app manages them.
- Reply in a line or two: what changed, in which frame.
`

/** Read on demand (see RULES_MD). Managed by the app: rewritten when it changes. */
export const AGENT_GUIDE = `# Shifty agent guide

Managed by Shifty (overwritten on update). Read when creating new screens.

## Files
- \`design/<page>/<NN-name>.html\`: one frame per file, a complete HTML document. Each
  subfolder of \`design/\` is a page; files directly in \`design/\` are "Page 1". Frames are
  ordered by file name, so prefix numbers (\`01-home.html\`, \`02-pricing.html\`).
- \`tokens.css\`: design tokens as CSS variables. Light values in \`:root\`, dark values in
  \`[data-theme="dark"]\`. Link it as \`../tokens.css\` from \`design/\`, \`../../tokens.css\` from a page.
- \`DESIGN.md\`: brief, tone, principles, decisions. Record directions the user agrees on.
- \`references/\`: inspiration images; \`references/references.json\` lists links and notes
  saying what to take from each. Look only at the ones relevant to the task.
- \`assets/\`: images used in designs; reference them relatively (\`../assets/x.png\`).
- \`components/<name>.html\`: reusable parts (see Components).
- \`.canvas/\`: app state (selection, frame positions, comments, history). Read \`selection.json\`;
  never edit.

## Frame template
\`\`\`html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="artboard" content="1440x1024" /> <!-- frame size: 1440x1024 desktop, 393x852 phone -->
    <title>Home — Desktop</title>                <!-- frame name on the canvas -->
    <link rel="stylesheet" href="../tokens.css" />
  </head>
  <body>
    <div layer-name="Home" style="display: flex; flex-direction: column; height: 100%;">…</div>
  </body>
</html>
\`\`\`

## Markup rules
- Inline styles only, flexbox layout (\`display: flex\`, \`gap\`, \`padding\`). No margins, grid,
  tables, \`<style>\` blocks, JavaScript (except the shader runtime below), frameworks or CDNs.
- Name meaningful elements with \`layer-name="…"\` (shown in the Layers panel).
- \`data-locked\` marks a layer the user locked: don't move, restyle or delete it unless asked.
- A frame may declare a layout grid, e.g.
  \`<meta name="layout-grid" content="columns: 12; gutter: 24; margin: 80">\`; align content to
  its columns (side padding = margin, gaps = gutter).
- Colors, type, spacing and radius come from tokens. Add a token to \`tokens.css\` instead of
  repeating a raw value.
- Icons as inline \`<svg>\` from \`canvas icon <name>\` (the project's icon set); images as \`<img>\`
  from \`assets/\`.
- An SVG file to put in a design (a logo, an illustration): \`canvas svg <file.svg>\` prints it
  cleaned for the page (no scripts, editor clutter or \`<style>\`, unique ids); paste that output.
- Basic shapes (rectangle, ellipse, line, arrow, polygon, star): \`canvas shape <kind> --size 80\`
  (\`--sides\`, \`--points\`, \`--radius\`, \`--fill\`) prints the markup Shifty's shape tools draw,
  so the user can edit it with the shape controls.
- Semantic tags where they fit (\`header\`, \`nav\`, \`section\`, \`button\`, \`a href\`, \`h1\`–\`h6\`, \`p\`);
  the user may change a layer's tag in the inspector.
- Several fills: \`background-color\` plus \`background-image\` with gradients and/or \`url(…)\`
  (comma-separated, top first) and matching \`background-size\` / \`-position\` / \`-repeat\` lists.
  Colours inside gradients stay tokens.
- An absolute layer (parent \`position: relative\`) follows its parent's size by what is set:
  \`left\` + \`width\` (left), \`right\` + \`width\` (right), \`left\` + \`right\` (both),
  \`left: calc(50% - 12px)\` (centre), \`%\` left and width (scale); the same for top / bottom.

## Components
- A component file is a frame-like document (same template, \`../tokens.css\`) whose first element
  in \`<body>\` is the component; its artboard meta is its size.
- Place one with \`<div data-component="card" style="…placement only…"></div>\`: the app fills in
  the markup and rebuilds every instance when \`components/card.html\` changes. Never copy a
  component's markup by hand, and give the instance only placement styles (position, left/top,
  flex, align-self, margin); anything else on it, like a different width, also needs
  \`data-override="style:width"\`.
- Inside an instance change only text or images, and list what you changed on that element:
  \`data-override="text"\` (also \`attr:src\`, \`style:color\`) so updates keep it.
- A part used on two or more screens (button, card, nav, tab bar) becomes a component first.

## Prototype links
- Make a layer clickable in Present mode with \`data-link="design/02-signup.html"\` (project path;
  \`back\` = previous screen, \`close\` = close the overlay, or an https:// URL).
- Optional, leave out the defaults: \`data-trigger\` click | hover | press | delay (with
  \`data-delay="1500"\` ms); \`data-transition\` instant | dissolve | push | move-in | smart (Smart
  Animate: layers with the same unique \`layer-name\` in both frames move into place);
  \`data-direction\` right | left | bottom | top; \`data-duration\` (ms, 300); \`data-easing\`
  ease-out | ease-in-out | ease-in | linear | spring.
- Overlay (sheet, modal, menu): \`data-open="overlay"\` with \`data-position\` center | bottom | top |
  left | right; the overlay is its own small frame. \`data-fixed="top"\` or \`"bottom"\` keeps a layer
  in place while a tall frame scrolls. \`<meta name="flow-start" content="Sign up">\` names a flow.

## Review comments
- The user may send numbered comments ("file → selector: text"; all in \`.canvas/comments.json\`).
  Fix each with a small edit and reply with one line per number. Don't edit the comments file.

## Shader fills
- For animated or textured backgrounds (aurora, lava, clouds, grain, dither, halftone…), use a
  preset by name; never write GLSL/WGSL. Give the layer \`position: relative; isolation: isolate;\`,
  make this its first child, and load the runtime in \`<head>\` with
  \`<script src="../assets/shifty-shaders.js" defer></script>\` (\`../../\` from a page):
  \`<canvas data-shader="aurora" data-colors="#7c3aed, #22d3a6, #38bdf8, #0b1026" data-speed="1"
  style="position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; pointer-events: none;
  border-radius: inherit;"></canvas>\`
- Presets (colors in order): ${PRESET_LIST}. Speed 0 = still.

## Working efficiently
- Find things with search (e.g. grep for a \`layer-name\` or text) instead of reading whole files.
- For a new screen in an existing page, read one existing frame of that page to match its
  structure and spacing; don't read every frame.
- Several screens: write each file once; don't draft and then rewrite.
- Edits: replace the smallest unique snippet (one element or one style value).
- Restyling across screens: change tokens; only touch frames for layout changes.
- Don't add comments, explanations or placeholder text the user didn't ask for.

## Design research
- Before a new screen or visual direction, look at \`DESIGN.md\` and relevant references; use
  the \`refero-design\` skill or Refero MCP tools if available. Don't design from generic taste.
`

const TOKENS_CSS = `/* Design tokens — starter placeholder. Replace the values once a direction is chosen. */
:root {
  /* color */
  --color-bg: #ffffff;
  --color-surface: #f5f5f5;
  --color-text: #111111;
  --color-muted: #666666;
  --color-border: #e5e5e5;
  --color-accent: #111111;
  --color-accent-text: #ffffff;

  /* type */
  --font-sans: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif;
  --text-xs: 12px;
  --text-sm: 14px;
  --text-md: 16px;
  --text-lg: 20px;
  --text-xl: 32px;
  --text-2xl: 48px;

  /* space */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-6: 24px;
  --space-8: 32px;
  --space-12: 48px;
  --space-16: 64px;

  /* radius */
  --radius-sm: 4px;
  --radius-md: 8px;
  --radius-lg: 16px;
}

* {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  height: 100%;
}

body {
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-sans);
}
`
