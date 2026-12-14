import { stripNodeIds } from './patch'
import { BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { getOuterHTML } from './patch'

/**
 * Exports a frame or one layer of it. Everything renders in a hidden window at the frame's
 * own size (never the canvas zoom), so the result matches the design file:
 * - PNG / JPG at 1×, 2×, 3× (zoom factor), PDF via printToPDF (vector text)
 * - HTML: one standalone file, tokens.css, fonts and images inlined as data URIs
 * - SVG: that HTML inside a <foreignObject> (opens in any browser)
 */

import type { ExportFormat, ExportJob } from '../shared/types'
export type { ExportFormat, ExportJob }
export const FORMATS: ExportFormat[] = ['png', 'jpg', 'svg', 'pdf', 'html']

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.css': 'text/css'
}

/** Reads <meta name="artboard" content="WxH"> (default 1440×900). */
export function frameSize(html: string) {
  const tag = /<meta\b[^>]*\bname=["']artboard["'][^>]*>/i.exec(html)?.[0]
  const m = tag && /\bcontent=["']\s*(\d+)\s*[x×]\s*(\d+)\s*["']/i.exec(tag)
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1440, height: 900 }
}

// ---------- standalone HTML (assets inlined) ----------

const isLocal = (u: string) => !!u && !/^(data:|https?:|blob:|#|mailto:|about:|javascript:)/i.test(u.trim())

/** Replaces local url(...) references in CSS with data URIs (paths relative to `base`). */
async function inlineCssUrls(css: string, base: string, root: string): Promise<string> {
  const re = /url\(\s*(['"]|&quot;)?([^'")]+?)\1\s*\)/gi
  const found = [...css.matchAll(re)]
  let out = css
  for (const m of found) {
    if (!isLocal(m[2])) continue
    const data = await dataUri(resolve(base, decodeURI(m[2])), root)
    if (data) out = out.split(m[0]).join(`url('${data}')`)
  }
  return out
}

async function dataUri(abs: string, root: string): Promise<string | null> {
  if (abs !== root && !abs.startsWith(root + sep)) return null // never read outside the project
  try {
    const bytes = await fs.readFile(abs)
    return `data:${MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream'};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

/** Inlines <link rel="stylesheet"> (as <style>), src="…" and style url(…) of an HTML string. */
async function inlineHtml(html: string, base: string, root: string): Promise<string> {
  let out = html
  for (const m of [...html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi)]) {
    const href = /\bhref=["']([^"']+)["']/i.exec(m[0])?.[1]
    if (!href || !isLocal(href)) continue
    const path = resolve(base, decodeURI(href))
    if (!path.startsWith(root + sep)) continue
    const css = await fs.readFile(path, 'utf8').catch(() => null)
    if (css === null) continue
    out = out.replace(m[0], `<style>\n${await inlineCssUrls(css, dirname(path), root)}\n</style>`)
  }
  for (const m of [...out.matchAll(/\s(src|poster)=(["'])([^"']*)\2/gi)]) {
    if (!isLocal(m[3])) continue
    const data = await dataUri(resolve(base, decodeURI(m[3])), root)
    if (data) out = out.replace(m[0], ` ${m[1]}="${data}"`)
  }
  return inlineCssUrls(out, base, root)
}

/** The frame (or a layer of it) as one self-contained HTML document. */
async function standaloneHtml(root: string, job: ExportJob, layer?: { width: number; height: number; inherited: string }) {
  const abs = join(root, job.file)
  const src = await fs.readFile(abs, 'utf8')
  const base = dirname(abs)
  // Drop app-only head tags; keep everything else as written.
  const clean = (h: string) => h.replace(/[ \t]*<meta\b[^>]*\bname=["'](artboard|layout-grid)["'][^>]*>\n?/gi, '')
  if (!job.selector || !layer) return inlineHtml(clean(src), base, root)
  const head = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(src)?.[1] ?? ''
  const links = [...head.matchAll(/<(link|style)\b[\s\S]*?(?:<\/style>|>)/gi)].map((m) => m[0]).join('\n    ')
  const title = /<title>([^<]*)<\/title>/i.exec(head)?.[1] ?? 'Export'
  const el = getOuterHTML(src, job.selector)
  const doc = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    ${links}
  </head>
  <body style="margin: 0;">
    <div style="${layer.inherited} width: ${layer.width}px; height: ${layer.height}px; display: flex; flex-direction: column;">
      ${el}
    </div>
  </body>
</html>
`
  return inlineHtml(doc, base, root)
}

// ---------- rendering ----------

async function openFrame(file: string, width: number, height: number, scale: number, offscreen = true): Promise<BrowserWindow> {
  const win = new BrowserWindow({
    show: false,
    width: Math.ceil(width * scale),
    height: Math.ceil(height * scale),
    useContentSize: true,
    enableLargerThanScreen: true,
    // Raster capture uses offscreen rendering; printing (PDF) needs a regular hidden window.
    webPreferences: { offscreen, sandbox: true, contextIsolation: true }
  })
  win.webContents.setAudioMuted(true)
  await win.loadURL(`canvas://project/${file.split('/').map(encodeURIComponent).join('/')}?export=${Date.now()}`)
  win.webContents.setZoomFactor(scale)
  await settle(win)
  return win
}

/**
 * Waits for fonts, <img>s and CSS background images (decoded), then two frames, so the capture
 * shows the finished layout.
 */
const settle = (win: BrowserWindow) =>
  win.webContents.executeJavaScript(`(() => {
    const load = (src) => new Promise((r) => { const i = new Image(); i.onload = () => (i.decode ? i.decode().catch(() => 0) : 0).then(r); i.onerror = r; i.src = src });
    const bg = new Set();
    for (const el of document.querySelectorAll('*')) {
      for (const m of getComputedStyle(el).backgroundImage.matchAll(/url\\(["']?([^"')]+)["']?\\)/g)) bg.add(m[1]);
    }
    return Promise.all([
      document.fonts.ready,
      ...[...document.images].map((i) => i.complete ? (i.decode ? i.decode().catch(() => 0) : 0) : new Promise((r) => { i.onload = i.onerror = r })),
      ...[...bg].map(load)
    ])
      .then(() => (window.__shiftyShadersReady ? Promise.race([window.__shiftyShadersReady(), new Promise((r) => setTimeout(r, 8000))]) : 0))
      .then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 100)))));
  })()`)

/** Layer box (CSS px) plus the text styles it inherits, read from the rendered frame. */
async function layerInfo(win: BrowserWindow, selector: string) {
  const info = await win.webContents.executeJavaScript(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const p = getComputedStyle(el.parentElement || document.body);
    const keep = ['color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align'];
    return {
      x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height,
      inherited: keep.map((k) => k + ': ' + p.getPropertyValue(k).replace(/"/g, "'") + ';').join(' ')
    };
  })()`)
  if (!info) throw new Error('That layer is no longer in the file')
  return info as { x: number; y: number; width: number; height: number; inherited: string }
}

/**
 * A vector layer (an <svg>, or a shape inside one) as a plain standalone SVG: the shapes
 * themselves, placed by their on-screen transform, with currentColor and var() resolved to the
 * colours they render with and Shifty's own attributes left out. Null for any other layer.
 */
async function vectorSvg(win: BrowserWindow, selector: string, box: { x: number; y: number; width: number; height: number }): Promise<string | null> {
  return win.webContents.executeJavaScript(`(() => {
    const NS = 'http://www.w3.org/2000/svg';
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!(el instanceof SVGGraphicsElement)) return null;
    const root = el.ownerSVGElement || el;
    const PAINT = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'fill-rule', 'clip-rule', 'fill-opacity', 'stroke-opacity', 'opacity', 'stop-color', 'stop-opacity', 'font-family', 'font-size', 'font-weight'];
    const INHERITED = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'fill-rule', 'fill-opacity', 'stroke-opacity'];
    const dynamic = (v) => /var\\(|currentcolor|inherit/i.test(v || '');
    /** Copies el's subtree, resolving dynamic paint and dropping layout and Shifty attributes. */
    const copy = (src) => {
      const out = src.cloneNode(false);
      for (const a of [...out.attributes]) {
        if (a.name === 'layer-name' || a.name.startsWith('data-') || a.name === 'class') out.removeAttribute(a.name);
        else if (PAINT.includes(a.name) && dynamic(a.value)) out.setAttribute(a.name, getComputedStyle(src).getPropertyValue(a.name));
      }
      const style = src.getAttribute && src.getAttribute('style');
      if (style) {
        const cs = getComputedStyle(src);
        for (const decl of style.split(';')) {
          const i = decl.indexOf(':');
          if (i < 0) continue;
          const prop = decl.slice(0, i).trim().toLowerCase();
          const val = decl.slice(i + 1).trim();
          if (!PAINT.includes(prop)) continue;
          out.setAttribute(prop, dynamic(val) ? cs.getPropertyValue(prop) : val);
        }
        out.removeAttribute('style');
      }
      for (const c of src.childNodes) {
        if (c.nodeType === 1) out.appendChild(copy(c));
        else if (c.nodeType === 3 && c.textContent.trim()) out.appendChild(c.cloneNode());
      }
      return out;
    };
    const r = el.getBoundingClientRect();
    // Everything the shapes inherit from the page (their layer's colour, a stroke set on the <svg>).
    const holder = el === root ? el : el.parentElement;
    const m = new DOMMatrix([1, 0, 0, 1, -r.left, -r.top]).multiply((el === root ? root.getScreenCTM() : el.parentElement.getScreenCTM()) || new DOMMatrix());
    const g = document.createElementNS(NS, 'g');
    const n = (v) => String(Math.round(v * 1000) / 1000);
    if (!(m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0)) g.setAttribute('transform', 'matrix(' + [m.a, m.b, m.c, m.d, m.e, m.f].map(n).join(' ') + ')');
    const cs = getComputedStyle(holder);
    // Initial values say nothing: leave them out.
    const DEFAULTS = { stroke: 'none', 'stroke-width': '1px', 'stroke-dasharray': 'none', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter', 'fill-rule': 'nonzero', 'fill-opacity': '1', 'stroke-opacity': '1' };
    for (const p of INHERITED) {
      const v = cs.getPropertyValue(p);
      if (v && DEFAULTS[p] !== v) g.setAttribute(p, p === 'stroke-width' ? v.replace(/px$/, '') : v);
    }
    const shapes = el === root ? [...root.childNodes].filter((c) => c.nodeType === 1 && c.localName !== 'defs') : [el];
    for (const c of shapes) g.appendChild(copy(c));
    // The layer box leaves strokes out: give them room, unless the SVG clips them on the page too.
    let pad = 0;
    if (!(el === root && getComputedStyle(root).overflow !== 'visible')) {
      const scale = Math.hypot(m.a, m.b);
      for (const s of [el, ...el.querySelectorAll('*')]) {
        if (!(s instanceof SVGGeometryElement)) continue;
        const c = getComputedStyle(s);
        if (c.stroke && c.stroke !== 'none') pad = Math.max(pad, (parseFloat(c.strokeWidth) || 0) * scale * (c.strokeLinejoin === 'miter' ? 2 : 1) / 2);
      }
      pad = Math.ceil(pad);
    }
    const out = document.createElementNS(NS, 'svg');
    out.setAttribute('width', String(${box.width} + 2 * pad));
    out.setAttribute('height', String(${box.height} + 2 * pad));
    out.setAttribute('viewBox', [-pad, -pad, ${box.width} + 2 * pad, ${box.height} + 2 * pad].join(' '));
    // Gradients and clip paths the shapes use.
    const used = new Set();
    const html = g.outerHTML;
    for (const mm of html.matchAll(/url\\(["']?#([^"')]+)|href="#([^"]+)"/g)) used.add(mm[1] || mm[2]);
    const defs = [...used].map((id) => root.querySelector('#' + CSS.escape(id))).filter(Boolean);
    if (defs.length) {
      const d = document.createElementNS(NS, 'defs');
      for (const x of defs) d.appendChild(copy(x));
      out.appendChild(d);
    }
    out.appendChild(g);
    // One element per line, except inside text (a line break there would add a space).
    return new XMLSerializer().serializeToString(out).replace(/>(<(?!\\/?(tspan|textPath)\\b)(?!\\/text>))/g, '>\\n$1');
  })()`)
}

/** Renders `job` and returns the file bytes. */
export async function renderExport(root: string, job: ExportJob): Promise<Buffer> {
  const src = await fs.readFile(join(root, job.file), 'utf8')
  const size = frameSize(src)
  const raster = job.format === 'png' || job.format === 'jpg'
  const scale = raster ? Math.min(4, Math.max(0.25, job.scale || 1)) : 1
  // Offscreen rendering doesn't capture WebGPU canvases (shader fills): use a regular hidden
  // window for those, as for PDF printing.
  const usesShaders = /data-shader=/.test(src)
  const win = await openFrame(job.file, size.width, size.height, scale, job.format !== 'pdf' && !usesShaders)
  try {
    const layer = job.selector ? await layerInfo(win, job.selector) : null
    const box = layer
      ? { x: Math.floor(layer.x), y: Math.floor(layer.y), width: Math.ceil(layer.width), height: Math.ceil(layer.height) }
      : { x: 0, y: 0, ...size }
    if (box.width < 1 || box.height < 1) throw new Error('Nothing to export: the layer has no size')
    // Above or left of the frame: shift the page so the whole layer can be captured.
    if (raster && (box.x < 0 || box.y < 0)) {
      const dx = Math.max(0, -box.x)
      const dy = Math.max(0, -box.y)
      await win.webContents.executeJavaScript(`document.documentElement.style.translate = '${dx}px ${dy}px'; 0`)
      box.x += dx
      box.y += dy
      await settle(win)
    }
    // A layer can stick out of its frame (e.g. below a fixed-height frame): grow the window to fit it.
    const needW = Math.max(size.width, box.x + box.width)
    const needH = Math.max(size.height, box.y + box.height)
    if (needW > size.width || needH > size.height) {
      win.setContentSize(Math.ceil(needW * scale), Math.ceil(needH * scale))
      await settle(win)
    }

    if (raster) {
      const img = await win.webContents.capturePage({
        x: Math.round(box.x * scale),
        y: Math.round(box.y * scale),
        width: Math.round(box.width * scale),
        height: Math.round(box.height * scale)
      })
      if (img.isEmpty()) throw new Error('The frame rendered empty')
      // A regular window captures at the screen's pixel density: bring it to the asked scale.
      const want = { width: Math.round(box.width * scale), height: Math.round(box.height * scale) }
      const out = img.getSize().width === want.width ? img : img.resize({ ...want, quality: 'best' })
      return job.format === 'png' ? out.toPNG() : out.toJPEG(92)
    }

    if (job.format === 'pdf') {
      if (layer) {
        // Show only the layer, pinned to the page's top-left at its rendered size.
        await win.webContents.executeJavaScript(`(() => {
          const el = document.querySelector(${JSON.stringify(job.selector)});
          const s = document.createElement('style');
          s.textContent = 'html, body { visibility: hidden !important; margin: 0 !important; overflow: hidden !important; } ' +
            '[data-shifty-export], [data-shifty-export] * { visibility: visible !important; }';
          document.head.appendChild(s);
          el.setAttribute('data-shifty-export', '');
          Object.assign(el.style, { position: 'fixed', left: '0px', top: '0px', margin: '0px', width: '${box.width}px', height: '${box.height}px', zIndex: '2147483647' });
        })()`)
        await settle(win)
      }
      return await win.webContents.printToPDF({
        printBackground: true,
        pageSize: { width: box.width / 96, height: box.height / 96 },
        margins: { top: 0, bottom: 0, left: 0, right: 0 }
      })
    }

    if (job.format === 'svg' && job.selector) {
      const svg = await vectorSvg(win, job.selector, box)
      if (svg) return Buffer.from(svg + '\n')
    }

    // Exports are for outside the project: no node ids (HTML and SVG alike).
    const html = stripNodeIds(await standaloneHtml(root, job, layer ? { ...layer, width: box.width, height: box.height } : undefined))
    if (job.format === 'html') return Buffer.from(html)

    // SVG: well-formed XHTML (parsed and re-serialised by the browser) in a foreignObject.
    const xhtml: string = await win.webContents.executeJavaScript(`(() => {
      const doc = new DOMParser().parseFromString(${JSON.stringify(html)}, 'text/html');
      doc.querySelectorAll('script').forEach((s) => s.remove());
      doc.body.style.margin = '0';
      const ser = new XMLSerializer();
      const head = [...doc.head.querySelectorAll('style')].map((s) => ser.serializeToString(s)).join('');
      return '<html xmlns="http://www.w3.org/1999/xhtml"><head>' + head + '</head>' + ser.serializeToString(doc.body) + '</html>';
    })()`)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${box.width}" height="${box.height}" viewBox="0 0 ${box.width} ${box.height}">
  <foreignObject x="0" y="0" width="${box.width}" height="${box.height}">${xhtml}</foreignObject>
</svg>
`
    return Buffer.from(svg)
  } finally {
    win.destroy()
  }
}

/** File name for an export: "Home — Desktop" → "home-desktop@2x.png". */
export function exportName(name: string, job: Pick<ExportJob, 'format' | 'scale'>) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'export'
  const suffix = (job.format === 'png' || job.format === 'jpg') && job.scale !== 1 ? `@${job.scale}x` : ''
  return `${base}${suffix}.${job.format}`
}

export const projectRel = (root: string, p: string) => relative(root, p).split(sep).join('/')
