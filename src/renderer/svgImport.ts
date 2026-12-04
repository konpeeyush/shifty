/**
 * Pasted SVG (e.g. Figma "Copy as SVG") → editable layers. Runs in the renderer so the browser
 * can measure the SVG: simple shapes (rect, circle, ellipse, text, image) become absolutely
 * positioned elements with inline styles; groups become named containers; everything else
 * (paths, polygons, gradients, rotated shapes) stays as a small inline <svg> of its own.
 */

const NS = 'http://www.w3.org/2000/svg'
const SKIP = /^(defs|title|desc|metadata|style|script|clippath|mask|lineargradient|radialgradient|pattern|filter|symbol|marker)$/
const SIMPLE = /^(rect|circle|ellipse|text|image)$/

type Box = { x: number; y: number; width: number; height: number }

const r2 = (n: number) => String(Math.round(n * 100) / 100)
const px = (n: number) => `${r2(n)}px`
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;')

/** Figma / Illustrator layer names: data-name, else id ("Frame_12" → "Frame 12"). */
const nameOf = (el: Element, fallback: string) =>
  (el.getAttribute('data-name') || el.getAttribute('id') || fallback).replace(/[_-]+/g, ' ').replace(/\s+\d+$/, (m) => m).trim() || fallback

const visible = (c: string) => !!c && c !== 'none' && !/rgba\([^)]*,\s*0\)$/.test(c)

/** Paint that a plain CSS color can express (no url(#gradient)). */
const plainPaint = (v: string) => !/url\(/.test(v)

/** Transform with no rotation / skew (so a box stays a box). */
const axisAligned = (m: DOMMatrix) => Math.abs(m.b) < 1e-6 && Math.abs(m.c) < 1e-6

const refsDefs = (el: Element) => /url\(#/.test(el.outerHTML) || !!el.querySelector?.('use')

export function looksLikeSvg(text: string): boolean {
  return /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(text)
}

/**
 * Removes everything that could run code. Pasted markup is mounted in the app's own window, where
 * even an <image onerror> would reach window.api.
 */
function sanitize(root: Element) {
  for (const el of [root, ...root.querySelectorAll('*')]) {
    const tag = el.localName.toLowerCase()
    const animatesUnsafe = /^(set|animate)/.test(tag) && /^(on|(xlink:)?href$)/i.test((el.getAttribute('attributeName') ?? '').trim())
    if (el !== root && (el.namespaceURI !== NS || tag === 'script' || tag === 'foreignobject' || animatesUnsafe)) {
      el.remove()
      continue
    }
    for (const a of [...el.attributes]) {
      const script = a.localName.toLowerCase() === 'href' && /^javascript:/i.test(a.value.replace(/[\u0000-\u0020]/g, ''))
      if (/^on/i.test(a.localName) || script) el.removeAttributeNode(a)
    }
  }
}

/** Converts SVG markup to layer HTML, or null if it isn't a usable SVG. */
export function svgToLayers(svgText: string, name = 'Vector'): string | null {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  const src = doc.documentElement
  if (src.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return null
  sanitize(src)

  // Mount it off screen so the browser can measure every element.
  const host = document.createElement('div')
  // Not visibility: hidden (the shapes would inherit it and look hidden to the walk below).
  host.style.cssText = 'position: fixed; left: -100000px; top: 0; opacity: 0; pointer-events: none;'
  const svg = document.importNode(src, true) as unknown as SVGSVGElement
  const vb = svg.viewBox?.baseVal
  if (!svg.getAttribute('width') && vb?.width) svg.setAttribute('width', String(vb.width))
  if (!svg.getAttribute('height') && vb?.height) svg.setAttribute('height', String(vb.height))
  host.appendChild(svg)
  document.body.appendChild(host)
  try {
    const root = svg.getBoundingClientRect()
    if (!root.width || !root.height) return null
    const defs = [...svg.querySelectorAll('defs')].map((d) => d.outerHTML).join('')
    const boxOf = (el: Element): Box => {
      const b = el.getBoundingClientRect()
      return { x: b.left - root.left, y: b.top - root.top, width: b.width, height: b.height }
    }
    /** Element-local → root-pixel matrix. */
    const toRoot = (el: SVGGraphicsElement) => new DOMMatrix([1, 0, 0, 1, -root.left, -root.top]).multiply(el.getScreenCTM() ?? new DOMMatrix())

    const place = (b: Box, parent: Box) => `position: absolute; left: ${px(b.x - parent.x)}; top: ${px(b.y - parent.y)}; width: ${px(b.width)}; height: ${px(b.height)};`

    /** Keeps an element as its own small <svg>, transform and inherited paint baked in. */
    const asSvg = (el: SVGGraphicsElement, parent: Box, indent: string, label: string) => {
      const b = boxOf(el)
      if (b.width <= 0 && b.height <= 0) return ''
      const clone = el.cloneNode(true) as SVGGraphicsElement
      const cs = getComputedStyle(el)
      for (const p of ['fill', 'stroke', 'stroke-width', 'fill-rule', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-opacity', 'stroke-opacity']) {
        if (!clone.getAttribute(p)) {
          const v = cs.getPropertyValue(p)
          if (v) clone.setAttribute(p, v)
        }
      }
      const m = toRoot(el)
      const w = Math.max(b.width, 1)
      const h = Math.max(b.height, 1)
      const identity = m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && Math.abs(m.e) < 1e-6 && Math.abs(m.f) < 1e-6
      const inner = identity ? clone.outerHTML : `<g transform="matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].map(r2).join(' ')})">${clone.outerHTML}</g>`
      return `${indent}<svg layer-name="${escAttr(label)}" xmlns="${NS}" width="${r2(w)}" height="${r2(h)}" viewBox="${r2(b.x)} ${r2(b.y)} ${r2(w)} ${r2(h)}" style="${place({ ...b, width: w, height: h }, parent)} overflow: visible;">${refsDefs(el) ? defs : ''}${inner}</svg>`
    }

    /** Does this subtree contain anything we can turn into real layers? */
    const hasSimple = (el: Element): boolean =>
      [...el.children].some((c) => {
        const t = c.tagName.toLowerCase()
        return !SKIP.test(t) && (SIMPLE.test(t) || ((t === 'g' || t === 'a' || t === 'svg') && hasSimple(c)))
      })

    let n = 0
    const walk = (el: SVGGraphicsElement, parent: Box, indent: string): string => {
      const tag = el.tagName.toLowerCase()
      if (SKIP.test(tag)) return ''
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') return ''
      const label = nameOf(el, tag === 'text' ? 'Text' : tag === 'g' ? 'Group' : tag === 'rect' ? 'Rectangle' : tag === 'image' ? 'Image' : 'Vector')
      const m = toRoot(el)
      const opacity = Number(cs.opacity) < 1 ? ` opacity: ${r2(Number(cs.opacity))};` : ''
      n++

      if (tag === 'g' || tag === 'a' || tag === 'svg') {
        if (!hasSimple(el)) return asSvg(el, parent, indent, label)
        const b = boxOf(el)
        const kids = [...el.children]
          .map((c) => walk(c as SVGGraphicsElement, b, indent + '  '))
          .filter(Boolean)
        if (!kids.length) return ''
        return `${indent}<div layer-name="${escAttr(label)}" style="${place(b, parent)}${opacity}">\n${kids.join('\n')}\n${indent}</div>`
      }

      if (!axisAligned(m)) return asSvg(el, parent, indent, label)
      const b = boxOf(el)
      const fill = cs.fill
      const stroke = cs.stroke
      const sw = parseFloat(cs.strokeWidth) * Math.abs(m.a)
      const fillOpacity = Number(cs.fillOpacity)
      const paint = (c: string, a: number) => (a < 1 ? c.replace(/^rgb\(([^)]*)\)$/, `rgba($1, ${r2(a)})`) : c)

      if (tag === 'rect' || tag === 'circle' || tag === 'ellipse') {
        if (!plainPaint(fill) || !plainPaint(stroke)) return asSvg(el, parent, indent, label)
        const styles = [place(b, parent)]
        if (visible(fill)) styles.push(`background: ${paint(fill, fillOpacity)};`)
        if (visible(stroke) && sw > 0) styles.push(`border: ${px(sw)} solid ${paint(stroke, Number(cs.strokeOpacity))};`)
        if (tag === 'rect') {
          const rx = parseFloat(el.getAttribute('rx') ?? el.getAttribute('ry') ?? '0') * Math.abs(m.a)
          if (rx > 0) styles.push(`border-radius: ${px(Math.min(rx, b.width / 2, b.height / 2))};`)
        } else styles.push('border-radius: 50%;')
        return `${indent}<div layer-name="${escAttr(label)}" style="${styles.join(' ')}${opacity}"></div>`
      }

      if (tag === 'image') {
        const href = el.getAttribute('href') ?? el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? ''
        if (!href) return ''
        return `${indent}<img layer-name="${escAttr(label)}" src="${escAttr(href)}" alt="" style="${place(b, parent)} object-fit: cover;${opacity}">`
      }

      if (tag === 'text') {
        if (!plainPaint(fill)) return asSvg(el, parent, indent, label)
        // One line per <tspan> that starts a new line (its own y), else the whole text.
        const lines: string[] = []
        let lastY: string | null = null
        const spans = [...el.querySelectorAll('tspan')]
        if (!spans.length) lines.push(el.textContent ?? '')
        for (const s of spans) {
          const y = s.getAttribute('y')
          if (y !== null && y !== lastY) lines.push(s.textContent ?? '')
          else lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + (s.textContent ?? '')
          if (y !== null) lastY = y
        }
        const size = parseFloat(cs.fontSize) * Math.abs(m.d)
        // Text is positioned but not sized, so editing it never clips.
        const styles = [
          `position: absolute; left: ${px(b.x - parent.x)}; top: ${px(b.y - parent.y)};`,
          `color: ${paint(fill, fillOpacity)};`,
          `font-family: ${cs.fontFamily.replace(/"/g, "'")};`,
          `font-size: ${px(size)};`,
          `font-weight: ${cs.fontWeight};`,
          cs.fontStyle === 'italic' ? 'font-style: italic;' : '',
          parseFloat(cs.letterSpacing) ? `letter-spacing: ${px(parseFloat(cs.letterSpacing) * Math.abs(m.a))};` : '',
          `line-height: ${lines.length > 1 ? px(b.height / lines.length) : px(b.height)};`,
          'white-space: nowrap;'
        ].filter(Boolean)
        return `${indent}<div layer-name="${escAttr(label.length > 32 ? label.slice(0, 32) : label)}" style="${styles.join(' ')}${opacity}">${lines.map((l) => esc(l.trim())).join('<br>')}</div>`
      }

      return asSvg(el, parent, indent, label)
    }

    const rootBox: Box = { x: 0, y: 0, width: root.width, height: root.height }
    const rootName = nameOf(svg, name)
    // Nothing editable inside (an icon, a logo): keep the whole SVG, sized, as one layer.
    if (!hasSimple(svg)) {
      const clean = src.cloneNode(true) as Element
      clean.setAttribute('width', r2(root.width))
      clean.setAttribute('height', r2(root.height))
      clean.setAttribute('layer-name', rootName)
      clean.setAttribute('style', `flex-shrink: 0;${clean.getAttribute('style') ? ' ' + clean.getAttribute('style') : ''}`)
      return new XMLSerializer().serializeToString(clean).replace(/\sxmlns(:\w+)?="[^"]*"/g, (m) => (/xlink/.test(m) ? m : '')).replace(/^<svg/, `<svg xmlns="${NS}"`)
    }
    // One top-level group (Figma wraps a frame in one): it becomes the root layer itself.
    const top = [...svg.children].filter((c) => !SKIP.test(c.tagName.toLowerCase()))
    const only = top.length === 1 && top[0].tagName.toLowerCase() === 'g' ? top[0] : null
    const kids = [...(only ?? svg).children].map((c) => walk(c as SVGGraphicsElement, rootBox, '  ')).filter(Boolean)
    void n
    return `<div layer-name="${escAttr(only ? nameOf(only, rootName) : rootName)}" style="position: relative; width: ${px(root.width)}; height: ${px(root.height)}; flex-shrink: 0;">\n${kids.join('\n')}\n</div>`
  } finally {
    host.remove()
  }
}
