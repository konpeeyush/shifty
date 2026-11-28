import { useEffect, useState } from 'react'

/**
 * Which agent is working on which frame, for the dot-matrix logo next to frame titles.
 * Signals: an agent terminal producing output (busy), a frame file changed by something
 * other than the app (an agent write), and frames the user sent an Ask about.
 */

const BUSY_MS = 4000 // terminal output within this window = agent is busy
const WRITE_MS = 6000 // show after an agent write for this long
const ASK_MAX_MS = 5 * 60 * 1000 // an Ask keeps the logo while the agent is busy, up to this long

const lastOutput = new Map<string, number>() // agent id → time of last terminal output
const frames = new Map<string, { agent: string; at: number; sticky: boolean }>()

window.api.onPtyData((sessionId) => {
  const agent = sessionId.split(':')[0]
  if (agent !== 'shell') lastOutput.set(agent, Date.now())
})

/** The agent that produced terminal output most recently (if recent). */
export function busyAgent(within = BUSY_MS): string | null {
  let best: string | null = null
  let t = Date.now() - within
  for (const [a, at] of lastOutput) if (at > t) (best = a), (t = at)
  return best
}

/** Mark a frame as being worked on (sticky = keep while the agent stays busy). */
export function markFrame(file: string, agent: string, sticky = false) {
  const prev = frames.get(file)
  frames.set(file, { agent, at: Date.now(), sticky: sticky || (!!prev?.sticky && prev.agent === agent) })
}

function current(): Record<string, string> {
  const now = Date.now()
  const out: Record<string, string> = {}
  for (const [file, f] of frames) {
    const busy = (lastOutput.get(f.agent) ?? 0) > now - BUSY_MS
    const live = now - f.at < WRITE_MS || (f.sticky && busy && now - f.at < ASK_MAX_MS)
    if (live) out[file] = f.agent
    else if (now - f.at > WRITE_MS) frames.delete(file)
  }
  return out
}

/** Frame file → agent id, refreshed a few times a second. */
export function useFrameAgents(): Record<string, string> {
  const [state, setState] = useState<Record<string, string>>({})
  useEffect(() => {
    const tick = () =>
      setState((prev) => {
        const next = current()
        const same = Object.keys(next).length === Object.keys(prev).length && Object.entries(next).every(([k, v]) => prev[k] === v)
        return same ? prev : next
      })
    const id = window.setInterval(tick, 500)
    // agent writes to design files mark that frame (app's own writes are ignored)
    const off = window.api.onProjectChanged((changes) => {
      for (const c of changes ?? []) {
        if (c.app || !/^design\/.+\.html?$/i.test(c.path)) continue
        // the agent that's printing now; else the one that printed most recently (idle tab)
        markFrame(c.path, busyAgent() ?? busyAgent(2 * 60 * 1000) ?? 'agent')
      }
      tick()
    })
    return () => {
      window.clearInterval(id)
      off()
    }
  }, [])
  return state
}
