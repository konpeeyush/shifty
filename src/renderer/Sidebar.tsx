import { useEffect, useState } from 'react'
import type { Project } from '../shared/types'
import { TerminalView } from './TerminalView'
import { Icon, type IconName } from './icons'

/** Agent CLIs we know how to show; detection decides which appear in the rail. */
const AGENTS: Record<string, { label: string; icon: IconName; color?: string }> = {
  claude: { label: 'Claude Code', icon: 'claude', color: '#D97757' },
  codex: { label: 'Codex', icon: 'chatgpt' },
  gemini: { label: 'Gemini CLI', icon: 'gemini', color: '#8AB4F8' },
  aider: { label: 'Aider', icon: 'commandLine' },
  opencode: { label: 'opencode', icon: 'commandLine' },
  shell: { label: 'Terminal', icon: 'terminal' }
}
const agentInfo = (id: string) => AGENTS[id] ?? { label: id, icon: 'commandLine' as IconName }

interface Session {
  /** Also the agent key: one session per agent */
  id: string
  /** Part of the PTY id; a closed and reopened tab starts a fresh shell */
  run: number
}

const ptyId = (s: Session) => `${s.id}:${s.run}`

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
          <div className="agent-head">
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
                      <Icon name={a.icon} size={14} />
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
                active={s.id === active}
              />
            ))}
            {!sessions.length && (
              <div className="agent-empty">
                <p>Start an agent in this project</p>
                <div className="agent-cards">
                  {rail.map((id) => {
                    const a = agentInfo(id)
                    return (
                      <button key={id} className="agent-card" onClick={() => open(id)}>
                        <span className="agent-card-icon" style={{ color: a.color }}>
                          <Icon name={a.icon} size={22} />
                        </span>
                        <span>{a.label}</span>
                      </button>
                    )
                  })}
                </div>
                {agents?.length === 0 && <p className="dim">No agent CLI found on your PATH (claude, codex, gemini…).</p>}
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
              <Icon name={a.icon} size={20} />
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
