/**
 * Injected into every design/*.html response (never written to disk). It lets the app
 * hit-test, measure and outline elements inside the cross-origin artboard iframe via
 * postMessage, while the iframe itself keeps pointer-events: none.
 *
 * Messages in:  { dc: 'hit', id, x, y } | { dc: 'query', id, selector }
 *               | { dc: 'tree', id }
 * Messages out: { dc: 'reply', id, data } | { dc: 'ready' }
 */
export const INSPECTOR_JS = String.raw`
(() => {
  if (window.__driftcanvas) return;
  window.__driftcanvas = true;
  const MAX_DEPTH = 24, MAX_CHILDREN = 300, HTML_LIMIT = 1200;
  const INLINE = /^(br|span|strong|em|b|i|a|small|sup|sub|code|mark|u|s|wbr)$/;

  // A text layer: has text and only inline children (e.g. "Line one<br>line two").
  const isText = (el) =>
    el.tagName.toLowerCase() !== 'svg' &&
    !!(el.textContent || '').trim() &&
    Array.prototype.every.call(el.children, (c) => INLINE.test(c.tagName.toLowerCase()));

  const selectorOf = (el) => {
    const parts = [];
    while (el && el !== document.body && el.parentElement) {
      const i = Array.prototype.indexOf.call(el.parentElement.children, el) + 1;
      parts.unshift(el.tagName.toLowerCase() + ':nth-child(' + i + ')');
      el = el.parentElement;
    }
    return parts.length ? 'body > ' + parts.join(' > ') : 'body';
  };

  const nameOf = (el) => {
    const n = el.getAttribute('layer-name');
    if (n) return n;
    const tag = el.tagName.toLowerCase();
    if (tag === 'svg') return 'Icon';
    if (tag === 'img') return el.getAttribute('alt') || 'Image';
    if (isText(el)) {
      const t = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
      return t.length > 32 ? t.slice(0, 32) + '…' : t;
    }
    return tag;
  };

  const pathOf = (el) => {
    const names = [];
    for (let e = el; e && e !== document.body; e = e.parentElement) names.unshift(nameOf(e));
    return names.join(' / ');
  };

  // Elements the user can select: skip html/body, script/style, and SVG internals.
  const selectable = (el) => {
    if (!el || el === document.body || el === document.documentElement) return null;
    const svg = el.closest && el.closest('svg');
    if (svg) el = svg;
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'link' || tag === 'br') return null;
    // Inline pieces of a text layer select the whole text layer.
    while (INLINE.test(el.tagName.toLowerCase()) && el.parentElement && el.parentElement !== document.body && isText(el.parentElement)) el = el.parentElement;
    return el;
  };

  const info = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const html = el.outerHTML;
    return {
      selector: selectorOf(el),
      path: pathOf(el),
      name: nameOf(el),
      tag: el.tagName.toLowerCase(),
      rect: { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height },
      html: html.length > HTML_LIMIT ? html.slice(0, HTML_LIMIT) + '…' : html,
      childCount: el.tagName.toLowerCase() === 'svg' ? 0 : el.children.length
    };
  };

  const tree = (el, depth) => {
    const kids = [];
    const text = isText(el);
    if (depth < MAX_DEPTH && el.tagName.toLowerCase() !== 'svg' && !text) {
      for (const c of Array.prototype.slice.call(el.children, 0, MAX_CHILDREN)) {
        if (selectable(c) === c) kids.push(tree(c, depth + 1));
      }
    }
    return { selector: selectorOf(el), name: nameOf(el), tag: el.tagName.toLowerCase(), text, children: kids };
  };

  const find = (selector) => {
    try { return selectable(document.querySelector(selector)); } catch { return null; }
  };

  addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object' || !m.dc || !e.source) return;
    let data = null;
    if (m.dc === 'hit') data = info(selectable(document.elementFromPoint(m.x - scrollX, m.y - scrollY)));
    else if (m.dc === 'query') data = info(find(m.selector));
    else if (m.dc === 'tree') data = Array.prototype.filter.call(document.body.children, (c) => selectable(c) === c).map((c) => tree(c, 0));
    else return;
    e.source.postMessage({ dc: 'reply', id: m.id, data }, '*');
  });

  const ready = () => parent.postMessage({ dc: 'ready' }, '*');
  if (document.readyState === 'complete') ready();
  else addEventListener('load', ready);
})();
`
