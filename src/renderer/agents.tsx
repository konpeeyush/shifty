import { useSyncExternalStore } from 'react'
import { Icon, type IconName } from './icons'
import antigravityColor from './assets/antigravity-color.svg'

/**
 * Agent CLIs we know how to show; detection decides which appear in the rail.
 * `img`: full-colour brand mark used instead of the mono icon. `short`: name used in sentences.
 */
export const AGENTS: Record<string, { label: string; short: string; icon: IconName; color?: string; img?: string }> = {
  claude: { label: 'Claude Code', short: 'Claude', icon: 'claude', color: '#D97757' },
  codex: { label: 'Codex', short: 'Codex', icon: 'chatgpt' },
  agy: { label: 'Antigravity', short: 'Antigravity', icon: 'antigravity', img: antigravityColor },
  gemini: { label: 'Gemini CLI', short: 'Gemini', icon: 'gemini', color: '#8AB4F8' },
  aider: { label: 'Aider', short: 'Aider', icon: 'commandLine' },
  opencode: { label: 'opencode', short: 'opencode', icon: 'commandLine' },
  shell: { label: 'Terminal', short: 'Terminal', icon: 'terminal' }
}
export const agentInfo = (id: string) => AGENTS[id] ?? { label: id, short: id, icon: 'commandLine' as IconName }

export function AgentIcon({ id, size }: { id: string; size: number }) {
  const a = agentInfo(id)
  if (a.img) return <img src={a.img} width={size} height={size} alt="" draggable={false} style={{ display: 'block' }} />
  return <Icon name={a.icon} size={size} />
}

/**
 * The agent the Ask bar (and comments) go to: the open agent tab, else the first detected agent.
 * The sidebar owns it; the canvas reads it to label the Ask pill.
 */
let target: string | null = null
const listeners = new Set<() => void>()
export function setAgentTarget(id: string | null) {
  if (id === target) return
  target = id
  listeners.forEach((l) => l())
}
export const useAgentTarget = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => target
  )
