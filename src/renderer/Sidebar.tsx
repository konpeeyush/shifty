import { useEffect, useRef, useState } from 'react'
import type { Project, Selection } from '../shared/types'
import { TerminalView } from './TerminalView'
import { Icon, type IconName } from './icons'
import { markFrame } from './agentActivity'
import mark from './assets/mark.svg?raw'
import antigravityColor from './assets/antigravity-color.svg'

/** Agent CLIs we know how to show; detection decides which appear in the rail. */
/** `img`: full-colour brand mark used instead of the mono icon. */
const AGENTS: Record<string, { label: string; icon: IconName; color?: string; img?: string }> = {
  claude: { label: 'Claude Code', icon: 'claude', color: '#D97757' },
  codex: { label: 'Codex', icon: 'chatgpt' },
  agy: { label: 'Antigravity', icon: 'antigravity', img: antigravityColor },
  gemini: { label: 'Gemini CLI', icon: 'gemini', color: '#8AB4F8' },
  aider: { label: 'Aider', icon: 'commandLine' },
  opencode: { label: 'opencode', icon: 'commandLine' },
  shell: { label: 'Terminal', icon: 'terminal' }
}
const agentInfo = (id: string) => AGENTS[id] ?? { label: id, icon: 'commandLine' as IconName }

function AgentIcon({ id, size }: { id: string; size: number }) {
  const a = agentInfo(id)
  if (a.img) return <img src={a.img} width={size} height={size} alt="" draggable={false} style={{ display: 'block' }} />
  return <Icon name={a.icon} size={size} />
}

interface Session {
  /** Also the agent key: one session per agent */
  id: string
  /** Part of the PTY id; a closed and reopened tab starts a fresh shell */
  run: number
  /** First prompt when the session was started from the Ask bar */
  prompt?: string
}

const ptyId = (s: Session) => `${s.id}:${s.run}`

/**
 * Reference to the selection the agent can act on (also in .canvas/selection.json). Layers go by
 * node id, which stays on the element when the file changes (`canvas node <id>` has the details);
 * the positional selector is only the fallback.
 */
const layerRef = (sel: Selection, id: string | null) =>
  id ? `"${sel.node!.path}" · node ${id} in ${sel.file}` : `"${sel.node!.path}" in ${sel.file} → ${sel.node!.selector}`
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

  // Ask bar: send to the agent tab in use, or start the first installed agent with the prompt.
  const stateRef = useRef({ sessions, active, agents })
  stateRef.current = { sessions, active, agents }
  useEffect(() => {
    const onAsk = async (e: Event) => {
      const detail = (e as CustomEvent<{ text: string; selection: Selection | null; selections?: Selection[]; files?: string[] }>).detail
      const { text, selection, selections } = detail
      const { sessions: ss, active: act, agents: ag } = stateRef.current
      const list = selections?.length ? selections : selection ? [selection] : []
      const message = list.length ? `${await describe(list)} ${text}` : text
      const files = [...new Set([...list.map((s) => s.file), ...(detail.files ?? [])])]
      // Version history: keep how things looked before the agent starts changing them.
      window.api.snapshot('before-agent').catch(() => undefined)
      const current = ss.find((s) => s.id === act && s.id !== 'shell') ?? ss.find((s) => s.id !== 'shell')
      if (current) {
        const id = ptyId(current)
        if (message.includes('\n')) {
          // Several lines (e.g. review comments): a bracketed paste keeps them in one prompt.
          window.api.ptyInput(id, `\x1b[200~${message}\x1b[201~`)
          window.setTimeout(() => window.api.ptyInput(id, '\r'), 150)
        } else window.api.ptyInput(id, message + '\r')
        setActive(current.id)
        for (const f of files) markFrame(f, current.id, true)
      } else {
        const agent = ag?.find((a) => a === 'claude') ?? ag?.[0]
        if (!agent) return
        for (const f of files) markFrame(f, agent, true)
        setSessions((s) => [...s.filter((x) => x.id !== agent), { id: agent, run: Date.now(), prompt: message }])
        setActive(agent)
      }
      onCollapsed(false)
    }
    window.addEventListener('shifty:ask', onAsk)
    return () => window.removeEventListener('shifty:ask', onAsk)
  }, [onCollapsed])

  // A new project means new shells in the new folder.
  useEffect(() => {
    setSessions([])
    setActive(null)
  }, [project?.root])

  const open = (id: string) => {
    if (id === active && !collapsed) return onCollapsed(true)
    setSessions((s) => (s.some((x) => x.id === id) ? s : [...s, { id, run: 0 }]))
    setActive(id)
    onCollapsed(false)
  }

  const close = (id: string) => {
    const next = sessions.filter((x) => x.id !== id)
    setSessions(next)
    if (active === id) setActive(next[next.length - 1]?.id ?? null)
  }

  const rail = [...(agents ?? []), 'shell']

  return (
    <>
      {/* Always mounted so terminals keep running while collapsed; width animates. */}
      <div className={`agent-panel-wrap${collapsed ? ' collapsed' : ''}`} style={{ width: collapsed ? 0 : width }} aria-hidden={collapsed}>
        <aside className="agent-panel sidebar" style={{ width }}>
          <div className="agent-head" hidden={!sessions.length}>
            <div className="agent-tabs">
              {sessions.map((s) => {
                const a = agentInfo(s.id)
                return (
                  <div
                    key={s.id}
                    className={`agent-tab${s.id === active ? ' on' : ''}`}
                    onClick={() => setActive(s.id)}
                    title={a.label}
                  >
                    <span style={{ color: a.color }} className="agent-tab-icon">
                      <AgentIcon id={s.id} size={14} />
                    </span>
                    <span className="agent-tab-label">{a.label}</span>
                    <button
                      className="icon-btn tiny"
                      title="Close"
                      onClick={(e) => {
                        e.stopPropagation()
                        close(s.id)
                      }}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
          <div className="agent-body">
            {sessions.map((s) => (
              <TerminalView
                key={`${project?.root ?? ''}:${ptyId(s)}`}
                id={ptyId(s)}
                agent={s.id === 'shell' ? undefined : s.id}
                prompt={s.prompt}
                active={s.id === active}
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
                      <button key={id} className="agent-card" onClick={() => open(id)}>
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
                <button className="agent-terminal-link" onClick={() => open('shell')}>
                  <Icon name="terminal" size={14} />
                  Open a plain terminal
                </button>
                <p className="agent-empty-foot dim">Uses your own CLI login. Nothing is sent through Shifty.</p>
              </div>
            )}
          </div>
        </aside>
      </div>
      <nav className="agent-rail" aria-label="Agents">
        {rail.map((id) => {
          const a = agentInfo(id)
          const running = sessions.some((s) => s.id === id)
          return (
            <button
              key={id}
              className={`rail-btn${id === active && !collapsed ? ' on' : ''}`}
              title={`${a.label}${running ? ' — running' : ''}`}
              onClick={() => open(id)}
              style={{ color: a.color }}
            >
              <AgentIcon id={id} size={20} />
              {running && <span className="rail-dot" />}
            </button>
          )
        })}
        <span className="spacer" />
        <button
          className="rail-btn"
          title={collapsed ? 'Show agent panel' : 'Hide agent panel'}
          onClick={() => (collapsed && !sessions.length ? open(rail[0]) : onCollapsed(!collapsed))}
        >
          <Icon name={collapsed ? 'panelOpen' : 'panelClose'} size={18} />
        </button>
      </nav>
    </>
  )
}
