import { useEffect, useState } from 'react'
import type { Project, Selection } from '../shared/types'
import { TerminalView } from './TerminalView'
import { Icon } from './icons'

interface Props {
  project: Project | null
  width: number
  selection: Selection | null
}

/** One-line reference the agent can act on without opening .canvas/selection.json. */
const describe = (sel: Selection) =>
  sel.node
    ? `[selected: "${sel.node.path}" in ${sel.file} → ${sel.node.selector}] `
    : `[selected: artboard "${sel.artboard}" (${sel.file})] `

export function Sidebar({ project, width, selection }: Props) {
  const [agents, setAgents] = useState<string[] | null>(null)
  const [agent, setAgent] = useState(() => localStorage.getItem('agent') ?? '')
  const [session, setSession] = useState(0)

  useEffect(() => {
    window.api.detectAgents().then((found) => {
      setAgents(found)
      setAgent((cur) => (found.includes(cur) ? cur : (found[0] ?? '')))
    })
  }, [])

  const choose = (a: string) => {
    setAgent(a)
    localStorage.setItem('agent', a)
  }

  const launch = () => {
    if (agent) window.api.ptyInput(`${agent}\r`)
  }

  const sendSelection = () => {
    if (!selection) return
    window.api.ptyInput(describe(selection))
    document.querySelector<HTMLTextAreaElement>('.sidebar .xterm-helper-textarea')?.focus()
  }

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-head">
        <select
          className="select"
          value={agent}
          onChange={(e) => choose(e.target.value)}
          disabled={!agents?.length}
        >
          {agents === null && <option>Detecting agents…</option>}
          {agents?.length === 0 && <option value="">No agent CLI found</option>}
          {agents?.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <button className="btn primary" onClick={launch} disabled={!agent}>
          Launch
        </button>
        <span className="spacer" />
        <button
          className="btn send"
          onClick={sendSelection}
          disabled={!selection}
          title={
            selection
              ? 'Type a reference to the selection into the terminal, then describe the change'
              : 'Select something on the canvas first'
          }
        >
          <Icon name="send" size={14} />
          Send selection
        </button>
        <button className="btn icon" title="Restart shell" onClick={() => setSession((s) => s + 1)}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <TerminalView key={`${project?.root ?? ''}:${session}`} />
    </aside>
  )
}
