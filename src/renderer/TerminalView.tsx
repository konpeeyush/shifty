import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'

/** One xterm.js view bound to the main-process shell. Remount it to restart the shell. */
export function TerminalView() {
  const host = useRef<HTMLDivElement>(null)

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
    fit.fit()

    const offData = window.api.onPtyData((d) => term.write(d))
    const offExit = window.api.onPtyExit((code) =>
      term.write(`\r\n\x1b[2m[shell exited with code ${code} — press ↻ to restart]\x1b[0m\r\n`)
    )
    const input = term.onData((d) => window.api.ptyInput(d))
    const resize = term.onResize(({ cols, rows }) => window.api.ptyResize(cols, rows))
    window.api.ptyStart(term.cols, term.rows)

    const ro = new ResizeObserver(() => {
      try {
        fit.fit()
      } catch {
        // hidden or zero-size; ignore
      }
    })
    ro.observe(el)
    term.focus()

    return () => {
      ro.disconnect()
      input.dispose()
      resize.dispose()
      offData()
      offExit()
      term.dispose()
    }
  }, [])

  return <div className="terminal-host" ref={host} />
}
