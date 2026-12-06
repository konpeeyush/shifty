import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SET, iconSets, iconSvg, searchIcons } from './icons'
import { findNode, formatNode } from './nodes'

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

async function run(args: string[], projectRoot: () => string | null): Promise<{ status: number; body: string }> {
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
export async function startCli(binDir: string, projectRoot: () => string | null): Promise<CliEnv> {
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
        const r = await run(args, projectRoot)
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
