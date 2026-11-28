import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'

interface Props {
  /** Terminal session id (one per agent tab) */
  id: string
  /** Agent CLI to launch in the shell, or undefined for a plain shell */
  agent?: string
  /** First prompt for the agent (passed as its argument) */
  prompt?: string
  active: boolean
}

/**
 * One xterm.js view bound to a main-process shell session. It stays mounted while its tab
 * is in the background so scrollback survives; remount (new key) to restart it.
 */
export function TerminalView({ id, agent, prompt, active }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)

  useEffect(() => {
    const el = host.current!
    const term = new Terminal({
      fontFamily: '"FiraCode Nerd Font Mono", "Symbols Nerd Font Mono", Menlo, "SF Mono", monospace',
      fontSize: 12.5,
      lineHeight: 1.15,
      cursorBlink: true,
      macOptionIsMeta: true,
      scrollback: 10000,
      theme: {
        background: '#1e1e1e',
        foreground: '#e4e4e7',
        cursor: '#e4e4e7',
        selectionBackground: '#3f3f4680'
      }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    termRef.current = term
    fitRef.current = fit
    try {
      fit.fit()
    } catch {
      // hidden; fitted when shown
    }

    const offData = window.api.onPtyData((sid, d) => sid === id && term.write(d))
    const offExit = window.api.onPtyExit((sid, code) => {
      if (sid === id) term.write(`\r\n\x1b[2m[exited with code ${code} — close this tab and click the agent again to restart]\x1b[0m\r\n`)
    })
    const input = term.onData((d) => window.api.ptyInput(id, d))
    const resize = term.onResize(({ cols, rows }) => window.api.ptyResize(id, cols, rows))
    window.api.ptyStart(id, term.cols, term.rows, agent, prompt)

    const ro = new ResizeObserver(() => {
      if (el.offsetWidth === 0) return
      try {
        fit.fit()
      } catch {
        // zero-size; ignore
      }
    })
    ro.observe(el)

    return () => {
      ro.disconnect()
      input.dispose()
      resize.dispose()
      offData()
      offExit()
      window.api.ptyKill(id)
      term.dispose()
      termRef.current = null
    }
    // agent is fixed for the life of a session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => {
    if (!active) return
    requestAnimationFrame(() => {
      try {
        fitRef.current?.fit()
      } catch {
        // ignore
      }
      termRef.current?.focus()
    })
  }, [active])

  return <div className="terminal-host" ref={host} data-session={id} style={{ display: active ? undefined : 'none' }} />
}
