import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { NodeInfo, Project, Selection } from '../shared/types'
import { TerminalView } from './TerminalView'
import { Icon } from './icons'
import { markFrame } from './agentActivity'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { AgentIcon, agentInfo, setAgentTarget } from './agents'
import mark from './assets/mark.svg?raw'

interface Session {
  /** Tab key; an agent can have several sessions */
  key: string
  agent: string
  /** "Claude Code 2": the tab's number among sessions of the same agent */
  n: number
  /** First prompt when the session was started from the Ask bar */
  prompt?: string
}

/** Each tab gets its own PTY; a closed and reopened tab starts a fresh shell. */
let seq = 0
const newKey = (agent: string) => `${agent}:${Date.now().toString(36)}${(seq++).toString(36)}`
const ptyId = (s: Session) => s.key

/**
 * Reference to the selection the agent can act on (also in .canvas/selection.json). Layers go by
 * node id, which stays on the element when the file changes (`canvas node <id>` has the details);
 * the positional selector is only the fallback.
 */
/** What kind of vector a layer is ("star, 5 points", "path in an SVG"), so the agent knows without reading the file; '' for other layers. */
function vectorKind(n: NodeInfo): string {
  const open = /^<[^>]*>/.exec(n.html)?.[0] ?? ''
  const attr = (k: string) => new RegExp(`\\s${k}="([^"]*)"`).exec(open)?.[1]
  const shape = attr('data-shape')
  if (shape === 'polygon') return `polygon, ${attr('data-sides') ?? 3} sides`
  if (shape === 'star') return `star, ${attr('data-points') ?? 5} points`
  if (shape === 'rect') return 'rectangle'
  if (shape) return shape
  if (n.vectorPart) return `${n.tag} in an SVG`
  if (n.tag === 'svg') return 'vector'
  return ''
}

const layerRef = (sel: Selection, id: string | null) => {
  const kind = vectorKind(sel.node!)
  const name = `"${sel.node!.path}"${kind ? ` (${kind})` : ''}`
  return id ? `${name} · node ${id} in ${sel.file}` : `${name} in ${sel.file} → ${sel.node!.selector}`
}
async function describe(list: Selection[]) {
  const layers = list.filter((s) => s.node)
  const ids = layers.length ? await window.api.nodeIds(layers.map((s) => ({ file: s.file, selector: s.node!.selector }))).catch(() => layers.map(() => null)) : []
  const idOf = (s: Selection) => ids[layers.indexOf(s)] ?? null
  const hint = ids.some(Boolean) ? '; `canvas node <id>` for details' : ''
  if (list.length === 1) {
    const s = list[0]
    return s.node ? `[selected: ${layerRef(s, idOf(s))}${hint}]` : `[selected: frame "${s.artboard}" (${s.file})]`
  }
  if (!layers.length) return `[selected: ${list.length} frames: ${list.map((s) => `"${s.artboard}" (${s.file})`).join(', ')}]`
  return `[selected: ${list.length} layers: ${list.map((s) => (s.node ? layerRef(s, idOf(s)) : `frame "${s.artboard}" (${s.file})`)).join('; ')}${hint}]`
}

interface Props {
  project: Project | null
  width: number
  collapsed: boolean
  onCollapsed: (v: boolean) => void
}

/**
 * Right side: a rail of agent logos (always visible) and a collapsible panel with one
 * terminal tab per agent. Clicking a logo opens (or focuses) a terminal running that agent;
 * clicking the active one again collapses the panel.
 */
export function Sidebar({ project, width, collapsed, onCollapsed }: Props) {
  const [agents, setAgents] = useState<string[] | null>(null)
  const [sessions, setSessions] = useState<Session[]>([])
  const [active, setActive] = useState<string | null>(null)

  useEffect(() => {
    window.api.detectAgents().then(setAgents)
  }, [])

  // Hidden terminals must not keep the keyboard; refocus the active one when reopened.
  useEffect(() => {
    const panel = document.querySelector('.agent-panel')
    if (collapsed) {
      if (panel?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur()
      return
    }
    const t = window.setTimeout(
      () => panel?.querySelector<HTMLElement>('.terminal-host:not([style*="none"]) .xterm-helper-textarea')?.focus(),
      120
    )
    return () => window.clearTimeout(t)
  }, [collapsed])

  /** The agent the Ask bar goes to: the open agent tab, else the last agent tab, else the default. */
  const targetOf = (ss: Session[], act: string | null, ag: string[] | null) =>
    ss.find((s) => s.key === act && s.agent !== 'shell') ?? [...ss].reverse().find((s) => s.agent !== 'shell') ?? null
  const defaultAgent = (ag: string[] | null) => ag?.find((a) => a === 'claude') ?? ag?.[0] ?? null
  useEffect(() => {
    setAgentTarget(targetOf(sessions, active, agents)?.agent ?? defaultAgent(agents))
  }, [sessions, active, agents])

  /** When each tab was started, so an Ask right after waits for the agent to come up. */
  const starting = useRef(new Map<string, number>())

  /** Opens a new tab running `agent`, numbered after the other tabs of that agent. */
  const spawn = (agent: string, prompt?: string) => {
    const key = newKey(agent)
    const cur = stateRef.current.sessions
    const session = { key, agent, prompt, n: Math.max(0, ...cur.filter((x) => x.agent === agent).map((x) => x.n)) + 1 }
    starting.current.set(key, Date.now())
    // Seen at once by an Ask that is still on its way (state only updates on the next render).
    stateRef.current = { ...stateRef.current, sessions: [...cur, session], active: key }
    setSessions((ss) => [...ss, session])
    setActive(key)
    onCollapsed(false)
    return key
  }

  // Ask bar: send to the agent tab in use, or start the first installed agent with the prompt.
  const stateRef = useRef({ sessions, active, agents })
  stateRef.current = { sessions, active, agents }
  useEffect(() => {
    const onAsk = async (e: Event) => {
      const detail = (e as CustomEvent<{ text: string; selection: Selection | null; selections?: Selection[]; files?: string[] }>).detail
      const { text, selection, selections } = detail
      const list = selections?.length ? selections : selection ? [selection] : []
      const message = list.length ? `${await describe(list)} ${text}` : text
      // Read the tabs after the await: another Ask may have started one meanwhile.
      const { sessions: ss, active: act, agents: ag } = stateRef.current
      const files = [...new Set([...list.map((s) => s.file), ...(detail.files ?? [])])]
      // Version history: keep how things looked before the agent starts changing them.
      window.api.snapshot('before-agent').catch(() => undefined)
      const current = targetOf(ss, act, ag)
      if (current) {
        const id = ptyId(current)
        const type = () => {
          if (message.includes('\n')) {
            // Several lines (e.g. review comments): a bracketed paste keeps them in one prompt.
            window.api.ptyInput(id, `\x1b[200~${message}\x1b[201~`)
            window.setTimeout(() => window.api.ptyInput(id, '\r'), 150)
          } else {
            // Enter in the same write reads as part of a paste to agents like Claude Code (a
            // newline, not a submit): send it on its own.
            window.api.ptyInput(id, message)
            window.setTimeout(() => window.api.ptyInput(id, '\r'), 150)
          }
        }
        // A tab started a moment ago may not be running yet: give the agent time to start.
        const fresh = starting.current.get(current.key)
        if (fresh && Date.now() - fresh < 4000) window.setTimeout(type, 4000 - (Date.now() - fresh))
        else type()
        setActive(current.key)
        for (const f of files) markFrame(f, current.agent, true)
        onCollapsed(false)
      } else {
        const agent = defaultAgent(ag)
        if (!agent) return
        for (const f of files) markFrame(f, agent, true)
        spawnRef.current(agent, message)
      }
    }
    window.addEventListener('shifty:ask', onAsk)
    return () => window.removeEventListener('shifty:ask', onAsk)
  }, [onCollapsed])
  const spawnRef = useRef(spawn)
  spawnRef.current = spawn

  // A new project means new shells in the new folder.
  useEffect(() => {
    setSessions([])
    setActive(null)
  }, [project?.root])

  /** Rail click: focus the agent's most recent tab (start one if none); again collapses the panel. */
  const open = (agent: string) => {
    const cur = sessions.find((s) => s.key === active)
    if (cur?.agent === agent && !collapsed) return onCollapsed(true)
    const last = [...sessions].reverse().find((s) => s.agent === agent)
    if (!last) return spawn(agent)
    setActive(last.key)
    onCollapsed(false)
  }

  const close = (key: string) => {
    const i = sessions.findIndex((x) => x.key === key)
    const next = sessions.filter((x) => x.key !== key)
    setSessions(next)
    // Like a browser: the neighbour to the right takes over, else the one to the left.
    if (active === key) setActive((next[i] ?? next[i - 1])?.key ?? null)
  }

  const rail = [...(agents ?? []), 'shell']
  const countOf = (agent: string) => sessions.filter((s) => s.agent === agent).length
  const labelOf = (s: Session) => {
    const a = agentInfo(s.agent)
    return countOf(s.agent) > 1 || s.n > 1 ? `${a.label} ${s.n}` : a.label
  }

  // The collapsed panel floats over the canvas, mirroring the left sidebar's pill.
  const [stage, setStage] = useState<Element | null>(null)
  useEffect(() => setStage(document.querySelector('.stage')), [project?.root])

  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; alignRight?: boolean } | null>(null)
  const newItems = (): MenuItem[] => [
    ...(agents ?? []).map((id): MenuItem => ({ label: agentInfo(id).label, icon: agentInfo(id).icon, onClick: () => spawn(id) })),
    ...(agents?.length ? (['separator'] as MenuItem[]) : []),
    { label: 'Terminal', icon: 'terminal', onClick: () => spawn('shell') }
  ]
  const menuAt = (el: HTMLElement, items: MenuItem[], side: 'below' | 'left') => {
    const r = el.getBoundingClientRect()
    setMenu(side === 'below' ? { x: r.left, y: r.bottom + 4, items } : { x: r.left - 6, y: r.top, items, alignRight: true })
  }

  // Tabs scroll; keep the active one in view.
  const tabsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    tabsRef.current?.querySelector('.agent-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active])

  return (
    <>
      {/* Always mounted so terminals keep running while collapsed; width animates. */}
      <div className={`agent-panel-wrap${collapsed ? ' collapsed' : ''}`} style={{ width: collapsed ? 0 : width }} aria-hidden={collapsed}>
        <aside className="agent-panel sidebar" style={{ width }}>
          <div className="agent-head">
            {!sessions.length && <span className="agent-head-title">Agents</span>}
            <div className="agent-tabs" ref={tabsRef} role="tablist">
              {sessions.map((s) => {
                const a = agentInfo(s.agent)
                return (
                  <div
                    key={s.key}
                    role="tab"
                    aria-selected={s.key === active}
                    className={`agent-tab${s.key === active ? ' on' : ''}`}
                    onClick={() => setActive(s.key)}
                    onAuxClick={(e) => e.button === 1 && close(s.key)}
                    title={labelOf(s)}
                    style={{ '--agent': a.color ?? 'var(--text)' } as React.CSSProperties}
                  >
                    <span className="agent-tab-icon">
                      <AgentIcon id={s.agent} size={14} />
                    </span>
                    <span className="agent-tab-label">{labelOf(s)}</span>
                    <button
                      className="agent-tab-close"
                      title="Close"
                      onClick={(e) => {
                        e.stopPropagation()
                        close(s.key)
                      }}
                    >
                      <Icon name="close" size={11} />
                    </button>
                  </div>
                )
              })}
            </div>
            <button className="agent-new" title="New session" onClick={(e) => menuAt(e.currentTarget, newItems(), 'below')}>
              <Icon name="plus" size={14} />
            </button>
            <span className="spacer" />
            <button className="agent-hide" title="Hide agent panel" onClick={() => onCollapsed(true)}>
              <Icon name="panelClose" size={16} />
            </button>
          </div>
          <div className="agent-body">
            {sessions.map((s) => (
              <TerminalView
                key={`${project?.root ?? ''}:${ptyId(s)}`}
                id={ptyId(s)}
                agent={s.agent === 'shell' ? undefined : s.agent}
                prompt={s.prompt}
                active={s.key === active}
              />
            ))}
            {!sessions.length && (
              <div className="agent-empty">
                <span className="agent-empty-mark" aria-hidden dangerouslySetInnerHTML={{ __html: mark }} />
                <h3>Who’s designing today?</h3>
                <p className="dim">
                  Pick an agent. It runs here in {project ? <b>{project.name}</b> : 'this project'} and its edits
                  show up live on the canvas.
                </p>
                <div className="agent-cards">
                  {(agents ?? []).map((id) => {
                    const a = agentInfo(id)
                    return (
                      <button key={id} className="agent-card" onClick={() => spawn(id)}>
                        <span className="agent-card-icon" style={{ color: a.color }}>
                          <AgentIcon id={id} size={40} />
                        </span>
                        <span className="agent-card-label">{a.label}</span>
                      </button>
                    )
                  })}
                </div>
                {agents?.length === 0 && (
                  <p className="agent-empty-hint dim">No agent CLI found on your PATH. Install Claude Code, Codex or Antigravity, then reopen the project.</p>
                )}
                <button className="agent-terminal-link" onClick={() => spawn('shell')}>
                  <Icon name="terminal" size={14} />
                  Open a plain terminal
                </button>
                <p className="agent-empty-foot dim">Uses your own CLI login. Nothing is sent through Shifty.</p>
              </div>
            )}
          </div>
        </aside>
      </div>
      {collapsed && stage && createPortal(
        <div className="right-float" aria-label="Agents">
          {rail.map((id) => {
            const a = agentInfo(id)
            const count = countOf(id)
            return (
              <button
                key={id}
                className={`float-agent${count ? ' running' : ''}`}
                title={`${a.label}${count ? ` — ${count} running` : ''}\nRight-click for a new session`}
                onClick={() => open(id)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  menuAt(e.currentTarget, [{ label: `New ${a.label} session`, icon: 'plus', onClick: () => spawn(id) }], 'below')
                }}
                style={{ '--agent': a.color ?? 'var(--text)' } as React.CSSProperties}
              >
                <AgentIcon id={id} size={22} />
                {count > 1 ? <span className="rail-count">{count}</span> : count === 1 ? <span className="rail-dot" /> : null}
              </button>
            )
          })}
          <span className="right-float-sep" />
          <button className="icon-btn" title="Show agent panel" onClick={() => onCollapsed(false)}>
            <Icon name="panelOpen" size={18} />
          </button>
        </div>,
        stage
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} alignRight={menu.alignRight} onClose={() => setMenu(null)} />}
    </>
  )
}
