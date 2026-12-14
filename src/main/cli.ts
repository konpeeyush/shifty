import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { DEFAULT_SET, iconSets, iconSvg, searchIcons } from './icons'
import { findNode, formatNode } from './nodes'
import { SHAPES, shapeHtml, type ShapeKind } from '../shared/shapes'

/**
 * The `canvas` command the agent runs in Shifty's terminals (instead of MCP tools). A tiny
 * script on the terminal's PATH posts its arguments to this local server (127.0.0.1, random
 * port, random token) and prints the answer, so the agent gets deterministic results without
 * spending tokens, e.g. `canvas icon arrow-right` prints a real icon's SVG.
 */

export interface CliEnv {
  binDir: string
  url: string
  token: string
}

const USAGE = `canvas: Shifty's helper for agents (works in Shifty's terminals)

  canvas icon <name> [--size 24] [--stroke 1.5] [--color #111] [--set hugeicons]
      Print an icon as inline SVG (stroke follows the text color by default).
  canvas icons <words…> [--set hugeicons]
      Search icon names, e.g. \`canvas icons arrow right\`.
  canvas sets
      List the icon sets.
  canvas svg <file.svg> [--name Logo]
      An SVG file (e.g. from Figma or Illustrator) cleaned for a page: scripts and editor
      clutter out, <style> rules moved onto the shapes, ids made unique; simple shapes and
      text become layers. Paste the output into the design file.
  canvas shape <rect|ellipse|line|arrow|polygon|star> [--size 100] [--width W --height H]
               [--sides 6] [--points 5] [--ratio 0.38] [--radius 8] [--fill #hex] [--stroke #hex]
      The exact markup the shape tools draw, so Shifty's shape controls (sides, points,
      corner radius) work on it. --stroke colours lines and arrows.
  canvas node <id> [--html | --css]
      A layer by its node id (data-node="…", as in "[selected: … · node n7k2 …]"):
      file, layer path, current selector, tokens it uses, inline CSS and HTML.
`

const SH = `#!/bin/sh
# Shifty "canvas" command (written by the app; talks to the running Shifty window).
if [ -z "$SHIFTY_URL" ]; then echo "canvas: run this inside a Shifty terminal" >&2; exit 1; fi
res=$(printf '%s\\n' "$@" | curl -sS -X POST --data-binary @- -H "X-Shifty-Token: $SHIFTY_TOKEN" -w '\\n%{http_code}' "$SHIFTY_URL/cli") || { echo "canvas: Shifty isn't reachable" >&2; exit 1; }
code=$(printf '%s' "$res" | tail -n 1)
body=$(printf '%s' "$res" | sed '$d')
if [ "$code" = "200" ]; then printf '%s\\n' "$body"; else printf '%s\\n' "$body" >&2; exit 1; fi
`

const CMD = `@echo off
rem Shifty "canvas" command (written by the app; talks to the running Shifty window).
curl -sS -X POST --data-binary "%*" -H "X-Shifty-Token: %SHIFTY_TOKEN%" -H "X-Shifty-Split: space" "%SHIFTY_URL%/cli"
`

/** Flags that take no value (`canvas node --html n7k2`). */
const SWITCHES = new Set(['html', 'css'])

/** Reads `--key value` flags; the rest are positional words. */
function parse(args: string[]) {
  const flags: Record<string, string> = {}
  const words: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=')
      flags[k] = v ?? (SWITCHES.has(k) ? '' : (args[++i] ?? ''))
    } else words.push(a)
  }
  return { flags, words }
}

/** Turns SVG markup into layer markup in the app window (the same import as pasting an SVG). */
export type SvgClean = (svg: string, name: string) => Promise<string | null>

const num = (v: string | undefined) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined)

async function run(args: string[], projectRoot: () => string | null, svgClean: SvgClean): Promise<{ status: number; body: string }> {
  const [cmd, ...rest] = args
  const { flags, words } = parse(rest)
  const root = projectRoot()
  const projectSet = root ? await readIconSet(root) : DEFAULT_SET
  const set = flags.set || projectSet
  if (!iconSets()[set]) return { status: 400, body: `canvas: unknown icon set "${set}". Sets: ${Object.keys(iconSets()).join(', ')}` }
  switch (cmd) {
    case 'icon': {
      const name = words.join('-').toLowerCase()
      if (!name) return { status: 400, body: 'canvas: usage: canvas icon <name>' }
      const svg = iconSvg(set, name, {
        size: flags.size ? Number(flags.size) : undefined,
        stroke: flags.stroke ? Number(flags.stroke) : undefined,
        color: flags.color
      })
      if (svg) return { status: 200, body: svg }
      const near = searchIcons(set, name.replace(/-/g, ' '), 8)
      return { status: 404, body: `canvas: no icon "${name}" in ${set}.${near.length ? ` Close: ${near.join(', ')}` : ` Try: canvas icons ${name.split('-')[0]}`}` }
    }
    case 'icons': {
      const names = searchIcons(set, words.join(' '), 60)
      return { status: 200, body: names.length ? names.join('\n') : `(no icons match "${words.join(' ')}")` }
    }
    case 'node': {
      const id = words[0]
      if (!id) return { status: 400, body: 'canvas: usage: canvas node <id> [--html | --css]' }
      if (!root) return { status: 400, body: 'canvas: no project is open in Shifty' }
      const found = await findNode(root, id)
      const part = 'html' in flags ? 'html' : 'css' in flags ? 'css' : undefined
      return { status: found.length ? 200 : 404, body: formatNode(id, found, part) }
    }
    case 'svg': {
      const path = words.join(' ')
      if (!path) return { status: 400, body: 'canvas: usage: canvas svg <file.svg>' }
      const abs = isAbsolute(path) ? path : root ? join(root, path) : null
      if (!abs) return { status: 400, body: 'canvas: no project is open in Shifty (give an absolute path)' }
      const text = await fs.readFile(abs, 'utf8').catch(() => null)
      if (text === null) return { status: 404, body: `canvas: can't read ${path}` }
      const html = await svgClean(text, flags.name || basename(abs, extname(abs)))
      return html ? { status: 200, body: html } : { status: 400, body: `canvas: ${path} isn't an SVG Shifty can read` }
    }
    case 'shape': {
      const kind = words[0]?.toLowerCase() as ShapeKind
      if (!SHAPES.some((x) => x.kind === kind)) return { status: 400, body: `canvas: usage: canvas shape <${SHAPES.map((x) => x.kind).join('|')}> [--size 100]` }
      const size = num(flags.size) ?? 100
      const w = num(flags.width) ?? size
      const h = num(flags.height) ?? size
      const html = shapeHtml(kind, w, h, 'flex-shrink: 0; ', 0, {
        sides: num(flags.sides),
        points: num(flags.points),
        ratio: num(flags.ratio),
        radius: num(flags.radius),
        fill: flags.fill || undefined,
        stroke: flags.stroke || undefined
      })
      return { status: 200, body: html }
    }
    case 'sets':
      return { status: 200, body: Object.values(iconSets()).map((s) => `${s.id}${s.id === projectSet ? ' (project)' : ''} — ${s.label}, ${s.names.length} icons`).join('\n') }
    default:
      return { status: cmd && cmd !== 'help' ? 400 : 200, body: USAGE }
  }
}

/** The project's icon set (`.canvas/project.json`), so every screen uses the same one. */
export async function readIconSet(root: string): Promise<string> {
  try {
    const p = JSON.parse(await fs.readFile(join(root, '.canvas', 'project.json'), 'utf8'))
    return typeof p.iconSet === 'string' && iconSets()[p.iconSet] ? p.iconSet : DEFAULT_SET
  } catch {
    return DEFAULT_SET
  }
}

export async function writeIconSet(root: string, set: string) {
  const p = join(root, '.canvas', 'project.json')
  const cur = await fs.readFile(p, 'utf8').then(JSON.parse).catch(() => ({}))
  await fs.mkdir(join(root, '.canvas'), { recursive: true })
  await fs.writeFile(p, JSON.stringify({ ...cur, iconSet: set }, null, 2) + '\n')
}

/** Starts the local server and writes the `canvas` scripts into `binDir`. */
export async function startCli(binDir: string, projectRoot: () => string | null, svgClean: SvgClean): Promise<CliEnv> {
  const token = randomBytes(24).toString('hex')
  const server = createServer((req, res) => {
    const reply = (status: number, body: string) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(body)
    }
    if (req.method !== 'POST' || req.url !== '/cli' || req.headers['x-shifty-token'] !== token) return reply(403, 'forbidden')
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      data += c
      if (data.length > 64 * 1024) req.destroy()
    })
    req.on('end', async () => {
      const split = req.headers['x-shifty-split'] === 'space' ? /\s+/ : /\n/
      const args = data.split(split).map((a) => a.trim()).filter(Boolean)
      try {
        const r = await run(args, projectRoot, svgClean)
        reply(r.status, r.body)
      } catch (e) {
        reply(500, `canvas: ${e instanceof Error ? e.message : String(e)}`)
      }
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port
  await fs.mkdir(binDir, { recursive: true })
  await fs.writeFile(join(binDir, 'canvas'), SH, { mode: 0o755 })
  await fs.chmod(join(binDir, 'canvas'), 0o755)
  await fs.writeFile(join(binDir, 'canvas.cmd'), CMD)
  return { binDir, url: `http://127.0.0.1:${port}`, token }
}
