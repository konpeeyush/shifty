import { useCallback, useEffect, useRef, useState } from 'react'
import type { Artboard, EditOp, NodeStyles, Project, Selection, Token } from '../shared/types'

/** Selector of the sibling `delta` places after the element (same tag assumed). */
const siblingSelector = (selector: string, delta: number) =>
  selector.replace(/:nth-child\((\d+)\)$/, (_m, n) => `:nth-child(${Number(n) + delta})`)
/** Same position, different tag (e.g. after wrapping in a div). */
const retag = (selector: string, tag: string) => selector.replace(/([a-z0-9-]+)(:nth-child\(\d+\))$/i, `${tag}$2`)
/** After ungrouping, the first former child sits where the group was. */
const firstChildInPlace = (selector: string) => selector.replace(/[a-z0-9-]+(:nth-child\(\d+\))$/i, '*$1')
import { nodeStyles, onFrameReady, onTextEdit, parentSelector, previewStyles, queryNode, startTextEdit } from './bridge'

type Changes = Record<string, string | null>

const COMMIT_MS = 250
/** A file we just wrote ourselves; keep its iframe (already previewed) instead of reloading. */
const SELF_WRITE_MS = 2500

interface Args {
  project: Project | null
  selection: Selection | null
  select: (sel: Selection | null) => void
  setArtboards: React.Dispatch<React.SetStateAction<Artboard[]>>
}

/**
 * In-app editing: live preview in the frame, debounced write-back to the HTML file through
 * the main process, undo/redo, text editing and frame resizing.
 */
export function useEditing({ project, selection, select, setArtboards }: Args) {
  const [styles, setStyles] = useState<NodeStyles | null>(null)
  const [tokens, setTokens] = useState<Token[]>([])
  const [toast, setToast] = useState('')
  const [editingText, setEditingText] = useState<{ file: string; selector: string } | null>(null)
  const selRef = useRef(selection)
  selRef.current = selection
  const selfWrites = useRef(new Map<string, number>())
  const pending = useRef(new Map<string, { ops: Map<string, Changes>; timer: number }>())
  const sizeTimer = useRef<number>(0)

  const isSelfWrite = useCallback((file: string) => {
    const t = selfWrites.current.get(file)
    return !!t && Date.now() - t < SELF_WRITE_MS
  }, [])
  const markSelf = (file: string) => selfWrites.current.set(file, Date.now())

  const fail = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((t) => (t === msg ? '' : t)), 5000)
  }, [])

  // ---------- tokens ----------
  useEffect(() => {
    setTokens([])
    if (!project) return
    const load = () => window.api.listTokens().then(setTokens)
    load()
    return window.api.onProjectChanged(load)
  }, [project?.root])

  // ---------- styles of the selection ----------
  const refreshStyles = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return setStyles(null)
    const st = await nodeStyles(sel.file, sel.node.selector)
    if (selRef.current === sel || selRef.current?.node?.selector === sel.node.selector) setStyles(st)
  }, [])

  useEffect(() => {
    refreshStyles()
  }, [selection?.file, selection?.node?.selector, refreshStyles])

  useEffect(
    () =>
      onFrameReady((file) => {
        if (selRef.current?.file === file) refreshStyles()
      }),
    [refreshStyles]
  )

  // ---------- generic edits ----------
  const apply = useCallback(
    async (file: string, ops: EditOp[], self = false) => {
      if (self) markSelf(file)
      const res = await window.api.applyEdits(file, ops)
      if (res.error) {
        selfWrites.current.delete(file)
        fail(res.error)
        // Reload the frame so the preview matches the file again.
        setArtboards((list) => list.map((a) => (a.file === file ? { ...a, version: `${a.version}*` } : a)))
      } else if (self) markSelf(file)
      return !res.error
    },
    [fail, setArtboards]
  )

  const flush = useCallback(
    (file: string) => {
      const p = pending.current.get(file)
      if (!p) return
      pending.current.delete(file)
      window.clearTimeout(p.timer)
      const ops: EditOp[] = [...p.ops].map(([selector, changes]) => ({ kind: 'style', selector, changes }))
      apply(file, ops, true)
    },
    [apply]
  )

  /** Style change on the selected element (or `selector`): preview now, write soon. */
  const editStyle = useCallback(
    async (changes: Changes, selector?: string) => {
      const sel = selRef.current
      if (!sel?.node) return
      const target = selector ?? sel.node.selector
      markSelf(sel.file)
      const info = await previewStyles(sel.file, target, changes)
      if (target === sel.node.selector && info && selRef.current?.node?.selector === target) {
        select({ ...sel, node: info })
      }
      refreshStyles()
      const p = pending.current.get(sel.file) ?? { ops: new Map<string, Changes>(), timer: 0 }
      p.ops.set(target, { ...(p.ops.get(target) ?? {}), ...changes })
      window.clearTimeout(p.timer)
      p.timer = window.setTimeout(() => flush(sel.file), COMMIT_MS)
      pending.current.set(sel.file, p)
    },
    [select, refreshStyles, flush]
  )

  const editAttr = useCallback(
    (name: string, value: string | null) => {
      const sel = selRef.current
      if (sel?.node) apply(sel.file, [{ kind: 'attr', selector: sel.node.selector, name, value }])
    },
    [apply]
  )

  /** Selects `selector` in `file` once that frame has reloaded after an edit. */
  const selectAfterReload = useCallback(
    (file: string, selector: string | null) => {
      const off = onFrameReady(async (f) => {
        if (f !== file) return
        off()
        const node = selector ? await queryNode(file, selector) : null
        const a = selRef.current
        select({ file, artboard: a?.file === file ? a.artboard : file, node })
      })
      window.setTimeout(off, 4000)
    },
    [select]
  )

  const removeSelected = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    flush(sel.file)
    const parent = parentSelector(sel.node.selector)
    if (await apply(sel.file, [{ kind: 'remove', selector: sel.node.selector }])) {
      select({ ...sel, node: null })
      // re-select the parent once the frame reloads
      if (parent) {
        const off = onFrameReady(async (file) => {
          if (file !== sel.file) return
          off()
          const node = await queryNode(file, parent)
          if (node) select({ ...sel, node })
        })
      }
    }
  }, [apply, flush, select])

  const duplicateSelected = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    flush(sel.file)
    if (await apply(sel.file, [{ kind: 'duplicate', selector: sel.node.selector }])) {
      selectAfterReload(sel.file, siblingSelector(sel.node.selector, 1))
    }
  }, [apply, flush, selectAfterReload])

  // ---------- clipboard & structure (context menu / shortcuts) ----------
  const copyStylesRef = useRef<string | null>(null)
  const [hasCopiedStyles, setHasCopiedStyles] = useState(false)

  const sourceOf = async (sel: Selection) => {
    if (!sel.node) return null
    flush(sel.file)
    const r = await window.api.readSource(sel.file, sel.node.selector)
    if (r.error) fail(r.error)
    return r.html ?? null
  }

  const copy = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    const html = await sourceOf(sel)
    if (html) await window.api.clipboardWrite(html)
  }, [])

  const copyAs = useCallback(async (kind: 'css' | 'selector' | 'path') => {
    const sel = selRef.current
    if (!sel?.node) return
    if (kind === 'selector') return window.api.clipboardWrite(sel.node.selector)
    if (kind === 'path') return window.api.clipboardWrite(`${sel.file} → ${sel.node.path}`)
    const html = await sourceOf(sel)
    const style = html && /^<[^>]*\sstyle="([^"]*)"/.exec(html)?.[1]
    window.api.clipboardWrite((style ?? '').split(';').map((d) => d.trim()).filter(Boolean).map((d) => `${d};`).join('\n'))
  }, [])

  /** Paste clipboard HTML (or text) after the selection, replacing it, or into a frame. */
  const paste = useCallback(
    async (mode: 'after' | 'replace' = 'after', text?: string) => {
      const sel = selRef.current
      if (!sel) return
      const raw = (text ?? (await window.api.clipboardRead())).trim()
      if (!raw) return
      const html = /^<[a-z]/i.test(raw) ? raw : `<div>${raw.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</div>`
      const tag = /^<([a-z0-9-]+)/i.exec(html)![1].toLowerCase()
      flush(sel.file)
      if (!sel.node) {
        if (await apply(sel.file, [{ kind: 'append', selector: 'body', html }])) selectAfterReload(sel.file, 'body > :nth-last-child(2)')
        return
      }
      const op: EditOp = mode === 'replace' ? { kind: 'replace', selector: sel.node.selector, html } : { kind: 'insertAfter', selector: sel.node.selector, html }
      if (await apply(sel.file, [op])) {
        selectAfterReload(sel.file, retag(siblingSelector(sel.node.selector, mode === 'replace' ? 0 : 1), tag))
      }
    },
    [apply, flush, selectAfterReload]
  )

  const copyStyles = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    const html = await sourceOf(sel)
    copyStylesRef.current = (html && /^<[^>]*\sstyle="([^"]*)"/.exec(html)?.[1]) || ''
    setHasCopiedStyles(true)
  }, [])

  const pasteStyles = useCallback(() => {
    const sel = selRef.current
    const st = copyStylesRef.current
    if (!sel?.node || st === null) return
    apply(sel.file, [{ kind: 'attr', selector: sel.node.selector, name: 'style', value: st.replace(/&quot;/g, "'") || null }])
  }, [apply])

  const wrapSelected = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    flush(sel.file)
    if (await apply(sel.file, [{ kind: 'wrap', selector: sel.node.selector }])) selectAfterReload(sel.file, retag(sel.node.selector, 'div'))
  }, [apply, flush, selectAfterReload])

  const unwrapSelected = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node || !sel.node.childCount) return
    flush(sel.file)
    if (await apply(sel.file, [{ kind: 'unwrap', selector: sel.node.selector }])) selectAfterReload(sel.file, firstChildInPlace(sel.node.selector))
  }, [apply, flush, selectAfterReload])

  const moveSelected = useCallback(
    async (to: 'front' | 'back' | 'forward' | 'backward') => {
      const sel = selRef.current
      if (!sel?.node) return
      flush(sel.file)
      const res = await window.api.applyEdits(sel.file, [{ kind: 'move', selector: sel.node.selector, to }])
      if (res.error) return fail(res.error)
      if (res.index) selectAfterReload(sel.file, sel.node.selector.replace(/:nth-child\(\d+\)$/, `:nth-child(${res.index})`))
    },
    [flush, fail, selectAfterReload]
  )

  /** Hide = display: none, remembering the previous inline display in data-display. */
  const toggleHidden = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    const html = await sourceOf(sel)
    if (!html) return
    const style = /^<[^>]*\sstyle="([^"]*)"/.exec(html)?.[1] ?? ''
    const display = /(?:^|;)\s*display\s*:\s*([^;]+)/.exec(style)?.[1]?.trim()
    const saved = /^<[^>]*\sdata-display="([^"]*)"/.exec(html)?.[1]
    const selector = sel.node.selector
    const ops: EditOp[] =
      display === 'none'
        ? [
            { kind: 'style', selector, changes: { display: saved && saved !== 'unset' ? saved : null } },
            { kind: 'attr', selector, name: 'data-display', value: null }
          ]
        : [
            { kind: 'attr', selector, name: 'data-display', value: display ?? 'unset' },
            { kind: 'style', selector, changes: { display: 'none' } }
          ]
    if (await apply(sel.file, ops)) selectAfterReload(sel.file, selector)
  }, [apply, selectAfterReload])

  // ---------- drag & drop, insert tools ----------

  /** Moves a layer to child `index` of `parent` (layers panel / canvas drag). */
  const moveNodeTo = useCallback(
    async (file: string, selector: string, parent: string, index: number) => {
      flush(file)
      const res = await window.api.applyEdits(file, [{ kind: 'moveTo', selector, parent, index }])
      if (res.error) return fail(res.error)
      if (res.selector) selectAfterReload(file, res.selector)
    },
    [flush, fail, selectAfterReload]
  )

  /** Inserts html as child `index` of `parent`, selects it, optionally starts text editing. */
  const insertNode = useCallback(
    async (file: string, parent: string, index: number, html: string, editText = false) => {
      flush(file)
      const res = await window.api.applyEdits(file, [{ kind: 'insertAt', parent, index, html }])
      if (res.error) return fail(res.error)
      if (!res.selector) return
      const selector = res.selector
      const off = onFrameReady(async (f) => {
        if (f !== file) return
        off()
        const node = await queryNode(file, selector)
        select({ file, artboard: selRef.current?.file === file ? selRef.current.artboard : file, node })
        if (editText && node && (await startTextEdit(file, selector))) setEditingText({ file, selector })
      })
      window.setTimeout(off, 4000)
    },
    [flush, fail, select]
  )

  /** Inserts imported images (assets/…) at a position, sized to fit. */
  const insertImages = useCallback(
    async (file: string, parent: string, index: number, assets: { path: string; width: number; height: number }[]) => {
      const up = '../'.repeat(file.split('/').length - 1)
      for (const [i, a] of assets.entries()) {
        const w = Math.round(Math.min(a.width, 480))
        const name = a.path.split('/').pop()!.replace(/\.[^.]+$/, '')
        const html = `<img layer-name="${name}" src="${up}${a.path}" alt="" style="width: ${w}px; height: auto; display: block;">`
        await insertNode(file, parent, index + i, html)
      }
    },
    [insertNode]
  )

  // ---------- frames as files ----------
  const duplicateFrame = useCallback(async (file: string) => {
    const created = await window.api.duplicateFrame(file)
    if (!created) fail('Could not duplicate the frame')
    return created
  }, [fail])

  const trashFrame = useCallback(async (file: string) => {
    if (await window.api.trashFrame(file)) {
      if (selRef.current?.file === file) select(null)
      setToast('Frame moved to the Trash')
      window.setTimeout(() => setToast((t) => (t === 'Frame moved to the Trash' ? '' : t)), 3000)
    } else fail('Could not move the frame to the Trash')
  }, [fail, select])

  // ---------- frames ----------
  const resizeFrame = useCallback(
    (file: string, width: number, height: number) => {
      const w = Math.max(1, Math.round(width))
      const h = Math.max(1, Math.round(height))
      markSelf(file)
      setArtboards((list) => list.map((a) => (a.file === file ? { ...a, width: w, height: h } : a)))
      window.clearTimeout(sizeTimer.current)
      sizeTimer.current = window.setTimeout(() => apply(file, [{ kind: 'size', width: w, height: h }], true), COMMIT_MS)
    },
    [apply, setArtboards]
  )

  const renameFrame = useCallback((file: string, title: string) => apply(file, [{ kind: 'title', title }]), [apply])

  /** Resize the selected element by dragging a handle: switches it to fixed size. */
  const resizeNode = useCallback(
    (width: number, height: number) => editStyle({ width: `${Math.max(0, Math.round(width))}px`, height: `${Math.max(0, Math.round(height))}px`, 'flex-grow': null, flex: null }),
    [editStyle]
  )

  // ---------- text ----------
  const beginTextEdit = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    flush(sel.file)
    if (await startTextEdit(sel.file, sel.node.selector)) setEditingText({ file: sel.file, selector: sel.node.selector })
  }, [flush])

  useEffect(
    () =>
      onTextEdit(async ({ file, selector, html }) => {
        setEditingText(null)
        if (html === null) return
        await apply(file, [{ kind: 'text', selector, html }], true)
        const node = await queryNode(file, selector)
        const sel = selRef.current
        if (sel && sel.file === file && node) select({ ...sel, node })
      }),
    [apply, select]
  )

  // ---------- undo / redo (from the Edit menu, so ⌘Z works everywhere) ----------
  useEffect(() => {
    const run = async (dir: 'undo' | 'redo') => {
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('input, textarea, [contenteditable="true"]')) return document.execCommand(dir)
      if (active?.closest('.sidebar')) return // the terminal handles its own keys
      for (const file of [...pending.current.keys()]) flush(file)
      const res = await (dir === 'undo' ? window.api.undo() : window.api.redo())
      if (res?.error) fail(res.error)
    }
    const offU = window.api.onMenu('undo', () => run('undo'))
    const offR = window.api.onMenu('redo', () => run('redo'))
    return () => {
      offU()
      offR()
    }
  }, [flush, fail])

  return {
    styles,
    tokens,
    toast,
    editingText,
    isSelfWrite,
    editStyle,
    editAttr,
    removeSelected,
    duplicateSelected,
    copy,
    copyAs,
    paste,
    copyStyles,
    pasteStyles,
    hasCopiedStyles,
    wrapSelected,
    unwrapSelected,
    moveSelected,
    toggleHidden,
    duplicateFrame,
    trashFrame,
    moveNodeTo,
    insertNode,
    insertImages,
    resizeFrame,
    renameFrame,
    resizeNode,
    beginTextEdit
  }
}
