import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { ProjectStatus } from '../shared/types'
import { DESIGN_MD_TEMPLATE } from './design'

/**
 * Step 3 — project generator. Deterministic, idempotent, never overwrites user content:
 * - tokens.css and design/ are created only if missing.
 * - CLAUDE.md / AGENTS.md get a managed block between markers; text outside it is untouched,
 *   and re-running replaces only the block (so later steps can update the rules).
 */

const START = '<!-- driftcanvas:start (managed by driftcanvas; edits inside are overwritten) -->'
const END = '<!-- driftcanvas:end -->'
const RULE_FILES = ['CLAUDE.md', 'AGENTS.md']

const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false
  )

/** 'none' | 'old' | 'current' — whether the file has the rules block and if it is up to date. */
async function blockState(p: string): Promise<'none' | 'old' | 'current'> {
  const text = await fs.readFile(p, 'utf8').catch(() => '')
  const s = text.indexOf(START)
  const e = text.indexOf(END, s)
  if (s === -1 || e === -1) return 'none'
  return text.slice(s + START.length, e).trim() === RULES_MD.trim() ? 'current' : 'old'
}

export async function projectStatus(root: string): Promise<ProjectStatus> {
  const [hasDesignDir, hasTokens, ...rules] = await Promise.all([
    exists(join(root, 'design')),
    exists(join(root, 'tokens.css')),
    ...RULE_FILES.map((f) => blockState(join(root, f)))
  ])
  return {
    hasDesignDir,
    hasTokens,
    hasRules: rules.every((r) => r !== 'none'),
    rulesCurrent: rules.every((r) => r === 'current')
  }
}

/** Inserts or replaces the managed block, preserving everything else in the file. */
export function upsertBlock(existing: string | null, body: string): string {
  const block = `${START}\n${body.trim()}\n${END}`
  if (existing === null) return `${block}\n`
  const s = existing.indexOf(START)
  const e = existing.indexOf(END, s)
  if (s !== -1 && e !== -1) return existing.slice(0, s) + block + existing.slice(e + END.length)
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
  return written
}

// Kept short on purpose: this text is loaded into the agent's context every session.
export const RULES_MD = `
## Driftcanvas design project

The user sees this folder live on a design canvas next to your terminal. Every
\`design/*.html\` file is one artboard; saving a file updates the canvas instantly.

### Files
- \`design/<page>/<NN-name>.html\` — one artboard per file, a complete HTML document. Each
  subfolder of \`design/\` is a page (e.g. \`design/onboarding/\`); files directly in \`design/\`
  are "Page 1". Artboards are laid out left to right by file name, so prefix numbers
  (\`01-home.html\`, \`02-pricing.html\`).
- \`tokens.css\` — the design system as CSS variables. Every artboard links it
  (\`../tokens.css\` from \`design/\`, \`../../tokens.css\` from a page folder).
- Images/fonts: put them in \`assets/\` and reference them relatively (\`../assets/x.png\`).

### Artboard template
\`\`\`html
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
\`\`\`

### Rules
- Inline styles only, flexbox layout (\`display: flex\`, \`gap\`, \`padding\`). No margins, grid,
  tables, or \`<style>\` blocks. Name meaningful elements with \`layer-name="…"\`.
- Use \`var(--token)\` from tokens.css for colors, type, spacing and radius. Add new tokens
  to tokens.css instead of hard-coding values; change a token to restyle every artboard.
- Icons as inline \`<svg>\`. No JavaScript, frameworks or external CDNs.
- Write a whole screen in one file write; make later changes as small edits.
- Don't screenshot or re-read files just to check the result — the user sees it live.

### Selection
- "this", "selected", "here" = what the user selected on the canvas. Read
  \`.canvas/selection.json\` (file, CSS selector from \`<body>\`, layer path, HTML snippet)
  and edit that element in that file. No file means nothing is selected.

### Design context (read before designing a new screen)
- \`DESIGN.md\` — the brief, tone, principles and agreed decisions. Follow it; when the user
  agrees on a new direction, record it there.
- \`references/\` — inspiration images (look at the relevant ones) and
  \`references/references.json\` (links with notes).
- \`tokens.css\` — light values in \`:root\`, dark values in \`[data-theme="dark"]\`.

### Design research
- Before designing a new screen or visual direction, research references first: use the
  \`refero-design\` skill / Refero MCP tools when available. Don't design from generic taste.
- tokens.css starts as a neutral placeholder; replace its values once a direction is chosen.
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
