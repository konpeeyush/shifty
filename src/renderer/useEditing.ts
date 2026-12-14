import { useCallback, useEffect, useRef, useState } from 'react'
import type { Artboard, EditOp, NodeStyles, Project, Selection, Token } from '../shared/types'

/** Selector of the sibling `delta` places after the element (same tag assumed). */
const siblingSelector = (selector: string, delta: number) =>
  selector.replace(/:nth-child\((\d+)\)$/, (_m, n) => `:nth-child(${Number(n) + delta})`)
/** Same position, different tag (e.g. after wrapping in a div). */
const retag = (selector: string, tag: string) => selector.replace(/([a-z0-9-]+)(:nth-child\(\d+\))$/i, `${tag}$2`)
/** After ungrouping, the first former child sits where the group was. */
const firstChildInPlace = (selector: string) => selector.replace(/[a-z0-9-]+(:nth-child\(\d+\))$/i, '*$1')
import { isSvgShapeHtml, nodeStyles, onFrameReady, onTextEdit, parentSelector, previewAttr, previewStyles, queryNode, startTextEdit, vectorRoot } from './bridge'
import { SHADER_SCRIPT, shaderCanvas, type ShaderPreset } from '../shared/shaders'
import { compareDoc, duplicatedSelectors, outermost, stepsOf } from './selectors'
import type { NodeInfo } from '../shared/types'

export type AlignKind = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom' | 'hdistribute' | 'vdistribute'

type Changes = Record<string, string | null>

const COMMIT_MS = 250
/** A file we just wrote ourselves; keep its iframe (already previewed) instead of reloading. */
const SELF_WRITE_MS = 2500

interface Args {
  project: Project | null
  /** Primary selection (the last one picked); drives the inspector */
  selection: Selection | null
  /** Everything selected (includes the primary) */
  selections: Selection[]
  select: (sel: Selection | null) => void
  selectMany: (list: Selection[]) => void
  /** Updates the measured node of a selected layer without changing what is selected */
  refreshNode: (file: string, selector: string, node: NodeInfo) => void
  setArtboards: React.Dispatch<React.SetStateAction<Artboard[]>>
}

/** Selected layers grouped by frame file, outermost only, in document order. */
const stripIds = (html: string) => html.replace(/\s+data-node=(["'])[^"']*\1/gi, '')
/** One line of a ⌘C node reference: [layer "…" · node n7k2 in design/x.html] */
const NODE_REF = /^\[layer ".*" · node (n[0-9a-z]{4}) in [^\]]+\]$/

function layersByFile(list: Selection[]) {
  const out = new Map<string, Selection[]>()
  for (const s of list) if (s.node) out.set(s.file, [...(out.get(s.file) ?? []), s])
  for (const [file, items] of out) {
    const keep = outermost(items.map((s) => s.node!.selector))
    out.set(file, items.filter((s) => keep.includes(s.node!.selector)).sort((a, b) => compareDoc(a.node!.selector, b.node!.selector)))
  }
  return out
}

/**
 * In-app editing: live preview in the frame, debounced write-back to the HTML file through
 * the main process, undo/redo, text editing and frame resizing.
 */
export function useEditing({ project, selection, selections, select, selectMany, refreshNode, setArtboards }: Args) {
  const [styles, setStyles] = useState<NodeStyles | null>(null)
  const [tokens, setTokens] = useState<Token[]>([])
  const [toast, setToast] = useState('')
  const [editingText, setEditingText] = useState<{ file: string; selector: string } | null>(null)
  const selRef = useRef(selection)
  selRef.current = selection
  const allRef = useRef(selections)
  allRef.current = selections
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
    // Several layers: note which properties differ, so the inspector can show "Mixed".
    const others = allRef.current.filter((s) => s.node && !(s.file === sel.file && s.node.selector === sel.node!.selector))
    if (st && others.length) {
      const all = await Promise.all(others.map((s) => nodeStyles(s.file, s.node!.selector)))
      const mixed = new Set<string>()
      for (const o of all) {
        if (!o) continue
        for (const k of Object.keys(st.computed)) if (o.computed[k] !== st.computed[k]) mixed.add(k)
        for (const k of new Set([...Object.keys(st.inline), ...Object.keys(o.inline)])) if (o.inline[k] !== st.inline[k]) mixed.add(k)
      }
      st.mixed = [...mixed]
    }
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

  /** Attribute changes not written yet (see editAttrLive). */
  const attrTimer = useRef<{ file: string; ops: Map<string, EditOp>; timer: number } | null>(null)

  const flush = useCallback(
    (file: string) => {
      const a = attrTimer.current
      if (a?.file === file) {
        attrTimer.current = null
        window.clearTimeout(a.timer)
        apply(file, [...a.ops.values()], true)
      }
      const p = pending.current.get(file)
      if (!p) return
      pending.current.delete(file)
      window.clearTimeout(p.timer)
      const ops: EditOp[] = [...p.ops].map(([selector, changes]) => ({ kind: 'style', selector, changes }))
      apply(file, ops, true)
    },
    [apply]
  )

  /** Previews a style change in one frame now and queues its write. */
  const queueStyle = useCallback(
    async (file: string, selector: string, changes: Changes) => {
      markSelf(file)
      const p = pending.current.get(file) ?? { ops: new Map<string, Changes>(), timer: 0 }
      p.ops.set(selector, { ...(p.ops.get(selector) ?? {}), ...changes })
      window.clearTimeout(p.timer)
      p.timer = window.setTimeout(() => flush(file), COMMIT_MS)
      pending.current.set(file, p)
      const info = await previewStyles(file, selector, changes)
      if (info) refreshNode(file, selector, info)
    },
    [flush, refreshNode]
  )

  /**
   * Style change on every selected layer (or only on `selector` in the primary's frame, e.g. its
   * parent): preview now, write soon.
   */
  const editStyle = useCallback(
    async (changes: Changes, selector?: string) => {
      const sel = selRef.current
      if (!sel?.node) return
      if (selector) await queueStyle(sel.file, selector, changes)
      else await Promise.all(allRef.current.filter((s) => s.node).map((s) => queueStyle(s.file, s.node!.selector, changes)))
      refreshStyles()
    },
    [queueStyle, refreshStyles]
  )

  /**
   * A change that depends on each layer's own styles (e.g. one padding side written as a shorthand
   * that keeps that layer's other sides): `fn` builds the changes from every selected layer's styles.
   */
  const editStylePer = useCallback(
    async (fn: (st: NodeStyles) => Changes | null) => {
      const list = allRef.current.filter((s) => s.node)
      await Promise.all(
        list.map(async (s) => {
          const st = await nodeStyles(s.file, s.node!.selector)
          const ch = st && fn(st)
          if (ch) await queueStyle(s.file, s.node!.selector, ch)
        })
      )
      refreshStyles()
    },
    [queueStyle, refreshStyles]
  )

  /** Per-layer style changes (alignment, nudging, dragging several absolute layers). */
  const editStyles = useCallback(
    async (items: { file: string; selector: string; changes: Changes }[]) => {
      await Promise.all(items.map((i) => queueStyle(i.file, i.selector, i.changes)))
      refreshStyles()
    },
    [queueStyle, refreshStyles]
  )

  const editAttr = useCallback(
    (name: string, value: string | null) => {
      const sel = selRef.current
      if (sel?.node) apply(sel.file, [{ kind: 'attr', selector: sel.node.selector, name, value }])
    },
    [apply]
  )

  /** Several attributes on the primary layer in one step (e.g. data-link + data-transition). */
  const editAttrs = useCallback(
    (changes: Record<string, string | null>) => {
      const sel = selRef.current
      if (!sel?.node) return
      const selector = sel.node.selector
      flush(sel.file)
      apply(sel.file, Object.entries(changes).map(([name, value]) => ({ kind: 'attr' as const, selector, name, value })))
    },
    [apply, flush]
  )

  /** Previews an attribute on any element of a frame now and queues its write (debounced). */
  const queueAttr = useCallback(
    (file: string, selector: string, name: string, value: string | null) => {
      markSelf(file)
      previewAttr(file, selector, name, value)
      if (attrTimer.current && attrTimer.current.file !== file) flush(attrTimer.current.file)
      const p = attrTimer.current ?? { file, ops: new Map<string, EditOp>(), timer: 0 }
      p.ops.set(`${selector}|${name}`, { kind: 'attr', selector, name, value })
      window.clearTimeout(p.timer)
      p.timer = window.setTimeout(() => flush(p.file), COMMIT_MS)
      attrTimer.current = p
    },
    [flush]
  )

  /** Attribute change on the primary layer with live preview; the write is debounced (sliders). */
  const editAttrLive = useCallback(
    (name: string, value: string | null, child?: string) => {
      const sel = selRef.current
      if (!sel?.node) return
      // `child`: a part inside the layer (e.g. "polygon:nth-child(1)" of a polygon shape)
      queueAttr(sel.file, child ? `${sel.node.selector} > ${child}` : sel.node.selector, name, value)
      refreshStyles()
    },
    [queueAttr, refreshStyles]
  )

  /** Edits that change the markup (e.g. a gradient added to an SVG's defs) as one step; the frame refreshes. */
  const applyOps = useCallback(
    async (file: string, ops: EditOp[]) => {
      flush(file)
      const ok = await apply(file, ops)
      refreshStyles()
      return ok
    },
    [apply, flush, refreshStyles]
  )

  /** Several attributes of one element (e.g. a shape's edited points): preview now, write soon. */
  const editAttrsAt = useCallback(
    (file: string, selector: string, attrs: Record<string, string | null>) => {
      for (const [name, value] of Object.entries(attrs)) queueAttr(file, selector, name, value)
      refreshStyles()
    },
    [queueAttr, refreshStyles]
  )

  /**
   * Adds a shader fill behind the selected layer's content: installs the runtime, loads it in
   * the frame's <head>, makes the layer a positioning context, inserts the <canvas> first.
   */
  const addShader = useCallback(
    async (preset: ShaderPreset) => {
      const sel = selRef.current
      if (!sel?.node) return
      flush(sel.file)
      await window.api.installShaders()
      const up = '../'.repeat(sel.file.split('/').length - 1)
      const selector = sel.node.selector
      const st = await nodeStyles(sel.file, selector)
      const changes: Changes = { isolation: 'isolate' }
      if (!st || st.computed.position === 'static') changes.position = 'relative'
      const ok = await apply(sel.file, [
        { kind: 'script', src: `${up}${SHADER_SCRIPT}` },
        { kind: 'style', selector, changes },
        { kind: 'insertAt', parent: selector, index: 0, html: shaderCanvas(preset) }
      ])
      if (ok) selectAfterReload(sel.file, `${selector} > canvas:nth-child(1)`)
    },
    [apply, flush]
  )

  /**
   * Removes a shader fill (the <canvas data-shader> `canvasSelector`) and the isolation it added
   * to its layer, then selects that layer.
   */
  const removeShader = useCallback(
    async (canvasSelector: string) => {
      const sel = selRef.current
      if (!sel) return
      flush(sel.file)
      const parent = parentSelector(canvasSelector) ?? 'body'
      const ok = await apply(sel.file, [
        { kind: 'remove', selector: canvasSelector },
        ...(parent !== 'body' ? [{ kind: 'style' as const, selector: parent, changes: { isolation: null } }] : [])
      ])
      if (ok && parent !== 'body') selectAfterReload(sel.file, parent)
    },
    [apply, flush]
  )

  /** Selects `selector` in `file` once that frame has reloaded after an edit. */
  const selectAfterReload = useCallback(
    (file: string, selector: string | null) => {
      // A "ready" from an earlier refresh can arrive first and still show the old DOM, so every
      // ready in the next few seconds selects again, until the user picks something else.
      let picked = false
      const off = onFrameReady(async (f) => {
        if (f !== file) return
        const a = selRef.current
        if (picked && (a?.file !== file || (a?.node?.selector ?? null) !== selector)) return off()
        picked = true
        const node = selector ? await queryNode(file, selector) : null
        select({ file, artboard: a?.file === file ? a.artboard : file, node })
      })
      window.setTimeout(off, 4000)
    },
    [select]
  )

  /** Applies several ops as one step, then selects `selector` once the frame shows the result. */
  const applyOpsAndSelect = useCallback(
    async (file: string, ops: EditOp[], selector: string) => {
      const ok = await applyOps(file, ops)
      if (ok) selectAfterReload(file, selector)
      return ok
    },
    [applyOps, selectAfterReload]
  )

  /** Selects several layers once their frames have reloaded (multi duplicate). */
  const selectManyAfterReload = useCallback(
    (items: { file: string; selector: string }[]) => {
      const files = new Set(items.map((i) => i.file))
      const done = new Set<string>()
      const key = (l: { file: string; node: { selector: string } | null }[]) => l.map((s) => `${s.file}|${s.node?.selector}`).sort().join(',')
      const want = key(items.map((i) => ({ file: i.file, node: { selector: i.selector } })))
      let picked = false
      // As in selectAfterReload: later readies select again (a stale one may come first).
      const off = onFrameReady(async (f) => {
        if (!files.has(f)) return
        done.add(f)
        if (done.size < files.size) return
        if (picked && key(allRef.current) !== want) return off()
        picked = true
        const nodes = await Promise.all(items.map((i) => queryNode(i.file, i.selector)))
        const list = items.flatMap((i, k) => (nodes[k] ? [{ file: i.file, artboard: allRef.current.find((s) => s.file === i.file)?.artboard ?? i.file, node: nodes[k] }] : []))
        selectMany(list)
      })
      window.setTimeout(off, 4000)
    },
    [selectMany]
  )

  /** Changes the tag of every selected layer (keeps attributes, styles and children). */
  const retagSelected = useCallback(
    async (tag: string) => {
      const list = allRef.current.filter((s) => s.node && s.node.tag !== tag)
      const landed: { file: string; selector: string }[] = []
      for (const [file, items] of layersByFile(list)) {
        flush(file)
        // Deepest first, so an outer layer's new tag can't break an inner one's selector.
        const ordered = [...items].sort((a, b) => b.node!.selector.length - a.node!.selector.length)
        if (!(await apply(file, ordered.map((s) => ({ kind: 'retag' as const, selector: s.node!.selector, tag })))))
          return
        for (const s of items) landed.push({ file, selector: s.node!.selector.replace(/(^|> )[a-z0-9-]+(:nth-child\(\d+\))?$/i, `$1${tag}$2`) })
      }
      if (landed.length === 1) selectAfterReload(landed[0].file, landed[0].selector)
      else if (landed.length) selectManyAfterReload(landed)
    },
    [apply, flush, selectAfterReload, selectManyAfterReload]
  )

  /** Replaces the primary layer with edited HTML (the inspector's Code view). */
  const replaceSelected = useCallback(
    async (html: string) => {
      const sel = selRef.current
      if (!sel?.node) return false
      const tag = /^\s*<([a-z][a-z0-9-]*)/i.exec(html)?.[1]?.toLowerCase()
      if (!tag) {
        fail('The code must start with an element, like <div …>.')
        return false
      }
      flush(sel.file)
      if (!(await apply(sel.file, [{ kind: 'replace', selector: sel.node.selector, html }]))) return false
      selectAfterReload(sel.file, sel.node.selector.replace(/(^|> )[a-z0-9-]+(:nth-child\(\d+\))?$/i, `$1${tag}$2`))
      return true
    },
    [apply, flush, fail, selectAfterReload]
  )

  /** Reads the primary layer's HTML as it is in the file. */
  const sourceOfSelected = useCallback(async () => {
    const sel = selRef.current
    return sel?.node ? sourceOf(sel) : null
  }, [])


  const removeSelected = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    const groups = layersByFile(allRef.current)
    if (groups.size === 1 && groups.get(sel.file)?.length === 1) {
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
      return
    }
    // Several layers: remove from the end of each file so earlier selectors stay valid.
    select(null)
    for (const [file, items] of groups) {
      flush(file)
      await apply(file, items.map((s) => s.node!.selector).reverse().map((selector) => ({ kind: 'remove' as const, selector })))
    }
  }, [apply, flush, select])

  const duplicateSelected = useCallback(async () => {
    const sel = selRef.current
    if (!sel?.node) return
    const groups = layersByFile(allRef.current)
    const next: { file: string; selector: string }[] = []
    for (const [file, items] of groups) {
      flush(file)
      const selectors = items.map((s) => s.node!.selector)
      if (await apply(file, [...selectors].reverse().map((selector) => ({ kind: 'duplicate' as const, selector })))) {
        duplicatedSelectors(selectors).forEach((selector) => next.push({ file, selector }))
      }
    }
    if (next.length === 1) return selectAfterReload(next[0].file, next[0].selector)
    selectManyAfterReload(next)
  }, [apply, flush, selectAfterReload, selectManyAfterReload])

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

  /** What ⌘C put on the clipboard (`text`) and the layers' HTML it stands for. */
  const copiedRef = useRef<{ text: string; html: string }>({ text: '', html: '' })
  const norm = (s: string) => s.replace(/\r\n/g, '\n').trim()

  /** HTML of the selected layers; a pasted copy is a new layer, so it doesn't keep node ids. */
  const selectedHtml = async () => {
    const sel = selRef.current
    if (!sel?.node) return { list: [] as Selection[], html: '' }
    const all = [...layersByFile(allRef.current).values()].flat()
    const list = all.length ? all : [sel]
    const parts = await Promise.all(list.map(sourceOf))
    return { list, html: stripIds(parts.filter(Boolean).join('\n')) }
  }

  /**
   * ⌘C copies node references ("[layer "Hero / Title" · node n7k2 in design/x.html]"), so pasting
   * into the agent's terminal hands it the layer instead of raw HTML. ⌘V on the canvas turns them
   * back into the layers.
   */
  const copy = useCallback(async () => {
    const { list, html } = await selectedHtml()
    if (!list.length) return
    const ids = await window.api.nodeIds(list.map((s) => ({ file: s.file, selector: s.node!.selector }))).catch(() => list.map(() => null))
    if (ids.some((id) => !id)) {
      // Couldn't name a layer (the file changed under it): fall back to its HTML.
      copiedRef.current = { text: html, html }
      return window.api.clipboardWrite(html)
    }
    const text = list.map((s, i) => `[layer "${s.node!.path}" · node ${ids[i]} in ${s.file}]`).join('\n')
    copiedRef.current = { text, html }
    await window.api.clipboardWrite(text)
  }, [])

  /** Copy as → HTML: the layers' source. */
  const copyHtml = useCallback(async () => {
    const { html } = await selectedHtml()
    if (!html) return
    copiedRef.current = { text: html, html }
    await window.api.clipboardWrite(html)
  }, [])

  /** Is this clipboard text the layers last copied here? (Windows rewrites line endings.) */
  const isOwnCopy = useCallback((text: string) => !!copiedRef.current.text && norm(text) === norm(copiedRef.current.text), [])

  /**
   * HTML for pasted node references (from ⌘C here, or a bare id from Copy as → Node ID).
   * null: not references (paste as text). 'missing': references to layers that are gone.
   */
  const resolveRefs = async (raw: string): Promise<string | null | 'missing'> => {
    if (isOwnCopy(raw) && copiedRef.current.html) return copiedRef.current.html
    const lines = norm(raw).split('\n').map((l) => l.trim()).filter(Boolean)
    const full = lines.map((l) => NODE_REF.exec(l)?.[1] ?? null)
    const bare = lines.length === 1 && /^n[0-9a-z]{4}$/.test(lines[0])
    if (!bare && (!lines.length || full.some((id) => !id))) return null
    const ids = bare ? [lines[0]] : (full as string[])
    const parts = await window.api.nodeHtml(ids)
    // A bare id that names nothing is just a word; a full reference to a deleted layer is not.
    if (parts.some((p) => !p)) return bare ? null : 'missing'
    return stripIds(parts.join('\n'))
  }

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
      let raw = (text ?? (await window.api.clipboardRead())).trim()
      if (!raw) return
      const resolved = await resolveRefs(raw)
      if (resolved === 'missing') return fail('The copied layer no longer exists, so there is nothing to paste.')
      raw = resolved ?? raw
      // Pasted layers are new: they never bring node ids (paste to replace included).
      const html = /^<[a-z]/i.test(raw) ? stripIds(raw) : `<div>${raw.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</div>`
      const tag = /^<([a-z0-9-]+)/i.exec(html)![1].toLowerCase()
      flush(sel.file)
      if (!sel.node) {
        if (await apply(sel.file, [{ kind: 'append', selector: 'body', html }])) selectAfterReload(sel.file, 'body > :nth-last-child(2)')
        return
      }
      // With a shape inside an SVG selected, HTML goes next to the whole SVG (a copied SVG shape stays in it).
      const at = sel.node.vectorPart && !isSvgShapeHtml(html) ? vectorRoot(sel.node.selector) : sel.node.selector
      const op: EditOp = mode === 'replace' ? { kind: 'replace', selector: at, html } : { kind: 'insertAfter', selector: at, html }
      if (await apply(sel.file, [op])) {
        selectAfterReload(sel.file, retag(siblingSelector(at, mode === 'replace' ? 0 : 1), tag))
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
    // A <div> can't sit inside an SVG.
    if (sel.node.vectorPart) return fail('Shapes inside an SVG can’t be wrapped in a frame.')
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
  /**
   * Hides (display: none, remembering the previous inline display in data-display) or shows layers.
   * Without `targets` it acts on the selection; without `hide` it flips the first layer's state.
   */
  const setHidden = useCallback(
    async (targets?: { file: string; selector: string; hide?: boolean }[], hide?: boolean) => {
      const sel = selRef.current
      const list: Selection[] = targets
        ? targets.map((t) => ({ file: t.file, artboard: t.file, node: { selector: t.selector } as NodeInfo }))
        : allRef.current
      const first = list.find((s) => s.node)
      if (!first) return
      const styleOf = (h: string) => /^<[^>]*\sstyle="([^"]*)"/.exec(h)?.[1] ?? ''
      const displayOf = (h: string) => /(?:^|;)\s*display\s*:\s*([^;]+)/.exec(styleOf(h))?.[1]?.trim()
      if (hide === undefined && !targets?.every((t) => t.hide !== undefined)) {
        const html = await sourceOf(first)
        if (!html) return
        hide = displayOf(html) !== 'none'
      }
      for (const [file, items] of layersByFile(list)) {
        const ops: EditOp[] = []
        for (const s of items) {
          const src = await sourceOf(s)
          if (!src) continue
          const display = displayOf(src)
          const saved = /^<[^>]*\sdata-display="([^"]*)"/.exec(src)?.[1]
          const selector = s.node!.selector
          // Each target can say what it wants (the Layers panel's solo shows one and hides others).
          const want = targets?.find((t) => t.file === file && t.selector === selector)?.hide ?? hide
          if (!want && display === 'none') {
            ops.push({ kind: 'style', selector, changes: { display: saved && saved !== 'unset' ? saved : null } }, { kind: 'attr', selector, name: 'data-display', value: null })
          } else if (want && display !== 'none') {
            ops.push({ kind: 'attr', selector, name: 'data-display', value: display ?? 'unset' }, { kind: 'style', selector, changes: { display: 'none' } })
          }
        }
        if (ops.length && (await apply(file, ops)) && sel?.node && file === sel.file) selectAfterReload(sel.file, sel.node.selector)
      }
    },
    [apply, selectAfterReload]
  )
  const toggleHidden = useCallback(() => setHidden(), [setHidden])

  /** Renames a layer in place (layer-name; an empty name removes the attribute). */
  const renameLayer = useCallback(
    async (file: string, selector: string, name: string) => {
      const sel = selRef.current
      const ok = await apply(file, [{ kind: 'attr', selector, name: 'layer-name', value: name.trim() || null }])
      if (ok && sel?.node && sel.file === file && sel.node.selector === selector) selectAfterReload(file, selector)
    },
    [apply, selectAfterReload]
  )

  /** Lock = data-locked on the layer: it can't be picked or moved on the canvas (still in Layers). */
  const toggleLocked = useCallback(
    async (target?: { file: string; selector: string; locked: boolean }) => {
      const sel = selRef.current
      const groups = target
        ? new Map([[target.file, [target.selector]]])
        : new Map([...layersByFile(allRef.current)].map(([f, items]) => [f, items.map((s) => s.node!.selector)]))
      if (!groups.size) return
      let lock: boolean
      if (target) lock = !target.locked
      else {
        const html = sel?.node ? await sourceOf(sel) : null
        lock = !(html && /^<[^>]*\sdata-locked\b/.test(html))
      }
      for (const [file, selectors] of groups) {
        flush(file)
        await apply(file, selectors.map((selector) => ({ kind: 'attr' as const, selector, name: 'data-locked', value: lock ? 'true' : null })))
      }
    },
    [apply, flush]
  )

  /**
   * Align / distribute absolutely positioned layers: several layers line up with their common
   * bounds; a single layer lines up inside its parent.
   */
  const align = useCallback(
    (kind: AlignKind) => {
      const list = allRef.current.filter((s) => s.node?.absolute && !s.node.locked)
      if (!list.length) return
      const rects = list.map((s) => s.node!.rect)
      const single = list.length === 1
      const pr = list[0].node!.parentRect
      const box = single
        ? pr ?? { x: 0, y: 0, width: 0, height: 0 }
        : {
            x: Math.min(...rects.map((r) => r.x)),
            y: Math.min(...rects.map((r) => r.y)),
            width: Math.max(...rects.map((r) => r.x + r.width)) - Math.min(...rects.map((r) => r.x)),
            height: Math.max(...rects.map((r) => r.y + r.height)) - Math.min(...rects.map((r) => r.y))
          }
      const targets = new Map<Selection, { x?: number; y?: number }>()
      if (kind === 'hdistribute' || kind === 'vdistribute') {
        if (list.length < 3) return
        const h = kind === 'hdistribute'
        const sorted = [...list].sort((a, b) => (h ? a.node!.rect.x - b.node!.rect.x : a.node!.rect.y - b.node!.rect.y))
        const total = sorted.reduce((t, s) => t + (h ? s.node!.rect.width : s.node!.rect.height), 0)
        const space = ((h ? box.width : box.height) - total) / (sorted.length - 1)
        let at = h ? box.x : box.y
        for (const s of sorted) {
          targets.set(s, h ? { x: at } : { y: at })
          at += (h ? s.node!.rect.width : s.node!.rect.height) + space
        }
      } else {
        for (const s of list) {
          const r = s.node!.rect
          if (kind === 'left') targets.set(s, { x: box.x })
          if (kind === 'hcenter') targets.set(s, { x: box.x + (box.width - r.width) / 2 })
          if (kind === 'right') targets.set(s, { x: box.x + box.width - r.width })
          if (kind === 'top') targets.set(s, { y: box.y })
          if (kind === 'vcenter') targets.set(s, { y: box.y + (box.height - r.height) / 2 })
          if (kind === 'bottom') targets.set(s, { y: box.y + box.height - r.height })
        }
      }
      editStyles(
        [...targets].map(([s, t]) => {
          const n = s.node!
          const changes: Changes = {}
          if (t.x !== undefined) changes.left = `${Math.round(t.x - (n.parentRect?.x ?? 0))}px`
          if (t.y !== undefined) changes.top = `${Math.round(t.y - (n.parentRect?.y ?? 0))}px`
          return { file: s.file, selector: n.selector, changes }
        })
      )
    },
    [editStyles]
  )

  /** Arrow keys: move the selected absolute layers by (dx, dy). */
  const nudge = useCallback(
    (dx: number, dy: number) => {
      const list = allRef.current.filter((s) => s.node?.absolute && !s.node.locked)
      editStyles(
        list.map((s) => {
          const n = s.node!
          return {
            file: s.file,
            selector: n.selector,
            changes: {
              left: `${Math.round(n.rect.x - (n.parentRect?.x ?? 0) + dx)}px`,
              top: `${Math.round(n.rect.y - (n.parentRect?.y ?? 0) + dy)}px`
            }
          }
        })
      )
    },
    [editStyles]
  )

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

  /**
   * Moves several siblings (same parent, document order) as a block so they sit before child
   * `index` of the other `siblingCount - items.length` children; keeps them selected.
   */
  const moveNodesTo = useCallback(
    async (file: string, items: { selector: string; tag: string }[], parent: string, index: number, siblingCount: number) => {
      if (items.length === 1) return moveNodeTo(file, items[0].selector, parent, index)
      flush(file)
      // Simulate the children's order; move the block's layers last-first in front of the anchor.
      const own = items.map((it) => stepsOf(it.selector).at(-1)!.n)
      const ids = Array.from({ length: Math.max(siblingCount, ...own) }, (_, k) => k + 1)
      let anchor: number | null = ids.filter((id) => !own.includes(id))[index] ?? null
      const ops: EditOp[] = []
      for (let k = items.length - 1; k >= 0; k--) {
        const cur = ids.indexOf(own[k])
        ids.splice(cur, 1)
        const to = anchor === null ? ids.length : ids.indexOf(anchor)
        ids.splice(to, 0, own[k])
        ops.push({ kind: 'moveTo', selector: `${parent} > ${items[k].tag}:nth-child(${cur + 1})`, parent, index: to })
        anchor = own[k]
      }
      if (await apply(file, ops)) {
        selectManyAfterReload(items.map((it, k) => ({ file, selector: `${parent} > ${it.tag}:nth-child(${ids.indexOf(own[k]) + 1})` })))
      }
    },
    [apply, flush, moveNodeTo, selectManyAfterReload]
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

  /** <meta name content> of a frame (e.g. its layout grid). */
  const setFrameMeta = useCallback(
    (file: string, name: string, content: string | null) => apply(file, [{ kind: 'meta', name, content }]),
    [apply]
  )

  const stylesRef = useRef(styles)
  stylesRef.current = styles

  /**
   * Resize (and for absolute layers move) the primary layer from a handle. Only the axes given
   * change: a dragged axis becomes Fixed (px); on the parent's main axis that also drops `flex`,
   * which would otherwise keep growing it. A layer anchored to the right / bottom keeps that anchor.
   */
  const resizeNode = useCallback(
    (size: { width?: number; height?: number; left?: number; top?: number }) => {
      const sel = selRef.current
      const st = stylesRef.current
      if (!sel?.node) return
      const n = sel.node
      const flexParent = !!st && /flex/.test(st.parent.display)
      const parentRow = !!st && st.parent.flexDirection.startsWith('row')
      const px = (v: number) => `${Math.max(0, Math.round(v))}px`
      const ch: Changes = {}
      if (size.width !== undefined) {
        ch.width = px(size.width)
        if (flexParent && parentRow) Object.assign(ch, { 'flex-grow': null, flex: null })
      }
      if (size.height !== undefined) {
        ch.height = px(size.height)
        if (flexParent && !parentRow) Object.assign(ch, { 'flex-grow': null, flex: null })
      }
      const pr = n.parentRect ?? { x: 0, y: 0, width: 0, height: 0 }
      if (size.left !== undefined) {
        if (n.anchors.right) ch.right = `${Math.round(pr.width - (size.left + (size.width ?? n.box.width)))}px`
        else ch.left = `${Math.round(size.left)}px`
      }
      if (size.top !== undefined) {
        if (n.anchors.bottom) ch.bottom = `${Math.round(pr.height - (size.top + (size.height ?? n.box.height)))}px`
        else ch.top = `${Math.round(size.top)}px`
      }
      if (Object.keys(ch).length) editStyle(ch)
    },
    [editStyle]
  )

  /** Rotation from the canvas handle (degrees; 0 removes the property). */
  const rotateNode = useCallback((deg: number) => editStyle({ rotate: Math.round(deg) % 360 ? `${Math.round(deg)}deg` : null }), [editStyle])

  /** ⌘-arrows: grow / shrink every selected layer by (dw, dh). */
  const resizeBy = useCallback(
    (dw: number, dh: number) => {
      const list = allRef.current.filter((s) => s.node && !s.node.locked)
      editStyles(
        list.map((s) => {
          const n = s.node!
          const changes: Changes = {}
          if (dw) changes.width = `${Math.max(1, Math.round(n.box.width + dw))}px`
          if (dh) changes.height = `${Math.max(1, Math.round(n.box.height + dh))}px`
          return { file: s.file, selector: n.selector, changes }
        })
      )
    },
    [editStyles]
  )

  /** Arrow keys on a flow layer: one place among its siblings (⇧: first / last). */
  const reorderSelected = useCallback(
    (dir: 'prev' | 'next', toEnd: boolean) => moveSelected(toEnd ? (dir === 'prev' ? 'back' : 'front') : dir === 'prev' ? 'backward' : 'forward'),
    [moveSelected]
  )

  /**
   * Drops layers dragged on the canvas into a container (any frame or component). In one file the
   * layers move; into another file each becomes one undo step (moved, or copied with ⌥). The layers
   * are selected again where they landed.
   */
  const moveNodes = useCallback(
    async (items: { file: string; selector: string }[], to: { file: string; parent: string; index: number }, copy: boolean) => {
      const ordered = [...items].sort((a, b) => (a.file === b.file ? compareDoc(a.selector, b.selector) : a.file < b.file ? -1 : 1))
      const landed: { file: string; selector: string }[] = []
      const within = ordered.every((it) => it.file === to.file)
      if (within && !copy) {
        // Last first, all at the same index: earlier selectors stay valid and the order is kept.
        const file = to.file
        flush(file)
        const ops: EditOp[] = [...ordered].reverse().map((it) => ({ kind: 'moveTo' as const, selector: it.selector, parent: to.parent, index: to.index }))
        const res = await window.api.applyEdits(file, ops)
        if (res.error) return fail(res.error)
        // The last op's selector is the first layer's new place; the rest follow it.
        const first = res.selector ?? `${to.parent} > *:nth-child(${to.index + 1})`
        ordered.forEach((_, k) => landed.push({ file, selector: siblingSelector(first, k).replace(/^(.*> )[a-z0-9-]+(:nth-child)/i, '$1*$2') }))
      } else {
        // Last first, each one right before the one inserted just now: the order is kept even when
        // the index is past the end (a drop "inside" a container), and every insert reports the
        // same place, so the k-th layer ends up k places after it.
        let index = to.index
        const nthOf = (sel: string) => Number(/:nth-child\((\d+)\)$/.exec(sel)?.[1] ?? 1) - 1
        // Same-file copies read their source first: inserting shifts the selectors after it.
        const copies = new Map<string, string>()
        for (const it of ordered)
          if (it.file === to.file && copy) {
            flush(it.file)
            const html = (await window.api.readSource(it.file, it.selector)).html
            if (html) copies.set(it.selector, html)
          }
        for (const it of [...ordered].reverse()) {
          flush(it.file)
          let selector: string | undefined
          if (it.file === to.file) {
            const html = copies.get(it.selector)
            const op: EditOp | null = copy ? (html ? { kind: 'insertAt', parent: to.parent, index, html } : null) : { kind: 'moveTo', selector: it.selector, parent: to.parent, index }
            if (!op) continue
            const res = await window.api.applyEdits(it.file, [op])
            if (res.error) return fail(res.error)
            selector = res.selector
          } else {
            flush(to.file)
            const res = await window.api.moveAcross({ from: it.file, selector: it.selector, to: to.file, parent: to.parent, index, copy })
            if (res.error) return fail(res.error)
            selector = res.selector
          }
          if (selector) {
            landed.unshift({ file: to.file, selector })
            index = nthOf(selector)
          }
        }
        // Several layers inserted at one index: each later one sits one place further.
        landed.forEach((l, k) => (l.selector = siblingSelector(l.selector, k).replace(/^(.*> )[a-z0-9-]+(:nth-child)/i, '$1*$2')))
      }
      if (landed.length === 1) selectAfterReload(landed[0].file, landed[0].selector)
      else if (landed.length) selectManyAfterReload(landed)
    },
    [flush, fail, selectAfterReload, selectManyAfterReload]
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
        if (node) refreshNode(file, selector, node)
      }),
    [apply, refreshNode]
  )

  // ---------- undo / redo (Edit menu, so ⌘Z works everywhere, and the canvas buttons) ----------
  const [history, setHistory] = useState({ undo: 0, redo: 0 })
  useEffect(() => window.api.onHistory(setHistory), [])
  useEffect(() => setHistory({ undo: 0, redo: 0 }), [project?.root])

  const stepHistory = useCallback(
    async (dir: 'undo' | 'redo') => {
      for (const file of [...pending.current.keys()]) flush(file)
      if (attrTimer.current) flush(attrTimer.current.file)
      const res = await (dir === 'undo' ? window.api.undo() : window.api.redo())
      if (res?.error) fail(res.error)
    },
    [flush, fail]
  )

  useEffect(() => {
    const run = async (dir: 'undo' | 'redo') => {
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('input, textarea, [contenteditable="true"]')) return document.execCommand(dir)
      if (active?.closest('.sidebar')) return // the terminal handles its own keys
      stepHistory(dir)
    }
    const offU = window.api.onMenu('undo', () => run('undo'))
    const offR = window.api.onMenu('redo', () => run('redo'))
    return () => {
      offU()
      offR()
    }
  }, [stepHistory])

  return {
    history,
    undo: () => stepHistory('undo'),
    redo: () => stepHistory('redo'),
    styles,
    tokens,
    toast,
    editingText,
    isSelfWrite,
    editStyle,
    editStyles,
    editAttr,
    editAttrs,
    editAttrLive,
    editAttrsAt,
    applyOps,
    applyOpsAndSelect,
    isOwnCopy,
    copyHtml,
    addShader,
    removeShader,
    toggleLocked,
    align,
    nudge,
    moveNodesTo,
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
    setHidden,
    editStylePer,
    retagSelected,
    replaceSelected,
    sourceOfSelected,
    renameLayer,
    duplicateFrame,
    trashFrame,
    moveNodeTo,
    insertNode,
    insertImages,
    resizeFrame,
    renameFrame,
    setFrameMeta,
    resizeNode,
    rotateNode,
    resizeBy,
    reorderSelected,
    moveNodes,
    beginTextEdit
  }
}
