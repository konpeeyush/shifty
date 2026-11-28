import { useEffect, useRef } from 'react'
import { ChatGptIcon, CommandLineIcon, GoogleGeminiIcon } from '@hugeicons/core-free-icons'
import { adaptTint, frameLogoSolve, paintFrameTinted, parseTint, seatMap, SOLVE_OPTS, type LogoBinding } from './logo/engine'
import { CLAUDE_POINTS } from './logo/claudePoints'
import { bakeIcon } from './logo/bake'
import { AntigravityIcon } from './icons'

type IconData = Parameters<typeof bakeIcon>[0]

/**
 * Animated agent logo in the Thinking Logos "solving" style: a dotted cube is scrambled and
 * solved, then assembles into the agent's mark and back. Claude uses the playground's baked
 * artwork; other agents are baked from their Hugeicons mark at runtime.
 */
export const AGENT_LOOK: Record<string, { color: string; label: string; icon?: IconData }> = {
  claude: { color: '#D97757', label: 'Claude' },
  codex: { color: '#2FD3A3', label: 'Codex', icon: ChatGptIcon as unknown as IconData },
  gemini: { color: '#8AB4F8', label: 'Gemini', icon: GoogleGeminiIcon as unknown as IconData },
  agy: { color: '#7FA6FF', label: 'Antigravity', icon: AntigravityIcon as unknown as IconData },
  agent: { color: '#C9C9D1', label: 'Agent', icon: CommandLineIcon as unknown as IconData }
}

const bindings = new Map<string, LogoBinding>()
function bindingFor(agent: string): LogoBinding {
  const key = AGENT_LOOK[agent] ? agent : 'agent'
  let b = bindings.get(key)
  if (!b) {
    const points = key === 'claude' ? CLAUDE_POINTS : bakeIcon(AGENT_LOOK[key].icon!)
    b = { points, seats: seatMap(points) }
    bindings.set(key, b)
  }
  return b
}

export function DotLogo({ agent, size = 64, dark = true }: { agent: string; size?: number; dark?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(size * dpr)
    canvas.height = Math.round(size * dpr)
    const ctx = canvas.getContext('2d')!
    const binding = bindingFor(agent)
    const tint = adaptTint(parseTint((AGENT_LOOK[agent] ?? AGENT_LOOK.agent).color)!, dark)
    const render = (t: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, size, size)
      paintFrameTinted(ctx, frameLogoSolve(size, t, SOLVE_OPTS, binding), dark, tint)
    }
    // reduced motion: one still frame from inside the hold
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      render(4.2)
      return
    }
    let raf = 0
    const loop = () => {
      render(performance.now() / 1000)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [agent, size, dark])
  const label = (AGENT_LOOK[agent] ?? AGENT_LOOK.agent).label
  return <canvas ref={ref} className="dot-logo" style={{ width: size, height: size }} role="img" aria-label={`${label} is working`} />
}
