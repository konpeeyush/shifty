/**
 * Injected into every design/*.html response (never written to disk). It lets the app
 * hit-test, measure and outline elements inside the cross-origin artboard iframe via
 * postMessage, while the iframe itself keeps pointer-events: none.
 *
 * Messages in:  { dc: 'hit', id, x, y } | { dc: 'query', id, selector } | { dc: 'tree', id }
 *               | { dc: 'styles', id, selector } | { dc: 'preview', id, selector, changes }
 *               | { dc: 'editText', id, selector } | { dc: 'marquee', id, rect }
 * Messages out: { dc: 'reply', id, data } | { dc: 'ready' }
 *               | { dc: 'textCommit', selector, html } | { dc: 'textCancel', selector }
 */
export const INSPECTOR_JS = String.raw`
(() => {
  if (window.__shifty) return;
  window.__shifty = true;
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

  // Locked layers (data-locked on the layer or an ancestor) can't be picked on the canvas.
  const isLocked = (el) => !!(el && el.closest && el.closest('[data-locked]'));

  // Topmost selectable, unlocked element at a point; locked ones let clicks through.
  const pickAt = (x, y) => {
    for (const raw of document.elementsFromPoint(x, y)) {
      const el = selectable(raw);
      if (el && !isLocked(el)) return el;
    }
    return null;
  };

  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
  };

  // Figma-style sizing: 'fixed' (explicit length), 'fill' (grows / stretches), 'fit' (hugs content).
  const sizing = (el, axis) => {
    const cs = getComputedStyle(el);
    const p = el.parentElement;
    const ps = p ? getComputedStyle(p) : null;
    const inline = el.style[axis];
    const flexParent = !!ps && /flex/.test(ps.display);
    const mainAxis = flexParent && (ps.flexDirection.indexOf('row') === 0) === (axis === 'width');
    if (cs.position === 'absolute' || cs.position === 'fixed') return inline ? 'fixed' : 'fit';
    if (mainAxis && parseFloat(cs.flexGrow) > 0) return 'fill';
    if (inline === '100%') return 'fill';
    if (inline && !/^(auto|fit-content|max-content|min-content)$/.test(inline)) return 'fixed';
    if (flexParent && !mainAxis) {
      const as = cs.alignSelf === 'auto' ? ps.alignItems : cs.alignSelf;
      if (as === 'stretch' || as === 'normal') return 'fill';
    }
    if (!flexParent && axis === 'width' && /^(block|flex|grid)$/.test(cs.display)) return 'fill';
    return 'fit';
  };

  const info = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const html = el.outerHTML;
    const parent = el.parentElement && el.parentElement !== document.body ? el.parentElement : null;
    return {
      parentRect: parent ? rectOf(parent) : null,
      isText: isText(el),
      absolute: /^(absolute|fixed)$/.test(getComputedStyle(el).position),
      locked: isLocked(el),
      sizing: { width: sizing(el, 'width'), height: sizing(el, 'height') },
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
    return { selector: selectorOf(el), name: nameOf(el), tag: el.tagName.toLowerCase(), text, hidden: getComputedStyle(el).display === 'none', locked: el.hasAttribute('data-locked'), children: kids };
  };

  // Drag-to-select inside a frame: the layers the box touches, at the shallowest level with
  // more than one hit (a single container that holds the whole box is entered instead).
  const marquee = (r) => {
    const hits = (box) => Array.prototype.filter.call(box.children, (c) => {
      if (selectable(c) !== c || isLocked(c) || getComputedStyle(c).display === 'none') return false;
      const b = rectOf(c);
      return b.width > 0 && b.height > 0 && b.x < r.x + r.width && b.x + b.width > r.x && b.y < r.y + r.height && b.y + b.height > r.y;
    });
    let box = document.body;
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      const found = hits(box);
      if (found.length !== 1) return found.map(info);
      const only = found[0];
      const b = rectOf(only);
      const holds = b.x <= r.x && b.y <= r.y && b.x + b.width >= r.x + r.width && b.y + b.height >= r.y + r.height;
      const container = !isText(only) && only.tagName.toLowerCase() !== 'svg' && only.children.length > 0;
      if (!holds || !container) return [info(only)];
      box = only;
    }
    return [];
  };

  const PROPS = ['display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'row-gap', 'column-gap',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'width', 'height', 'position', 'left', 'top',
    'overflow', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'opacity', 'mix-blend-mode', 'background-color', 'background-image', 'outline-width', 'outline-style', 'outline-color',
    'outline-offset', 'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-style',
    'border-top-color', 'box-shadow', 'filter', 'backdrop-filter', 'color', 'font-family', 'font-size', 'font-weight',
    'line-height', 'letter-spacing', 'text-align', 'rotate', 'transform', 'flex-grow', 'align-self', 'z-index'];

  const styles = (el) => {
    if (!el) return null;
    const inline = {};
    for (let i = 0; i < el.style.length; i++) {
      const p = el.style[i];
      const v = el.style.getPropertyValue(p);
      if (v) inline[p] = v; // longhands of a var() shorthand read as '' — skip them
    }
    // Shorthands the author wrote (e.g. padding, background, border) as written.
    const raw = el.getAttribute('style') || '';
    raw.split(';').forEach((d) => {
      const i = d.indexOf(':');
      if (i > 0) inline[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
    });
    const cs = getComputedStyle(el);
    const computed = {};
    PROPS.forEach((p) => { computed[p] = cs.getPropertyValue(p); });
    const p = el.parentElement;
    const ps = p ? getComputedStyle(p) : null;
    const seen = new Set();
    const walk = (e, n) => {
      if (n.count++ > 400) return;
      const s = getComputedStyle(e);
      ['color', 'background-color', 'border-top-color'].forEach((p) => {
        if (p === 'border-top-color' && parseFloat(s.borderTopWidth) === 0) return;
        if (p === 'color' && !isText(e)) return;
        const v = s.getPropertyValue(p);
        if (v && v !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(v)) seen.add(v);
      });
      for (const c of e.children) if (selectable(c) === c) walk(c, n);
    };
    walk(el, { count: 0 });
    const data = {};
    for (const a of el.attributes) if (a.name.indexOf('data-') === 0) data[a.name.slice(5)] = a.value;
    const shader = Array.prototype.find.call(el.children, (c) => c.tagName.toLowerCase() === 'canvas' && c.hasAttribute('data-shader'));
    return {
      data, shaderChild: shader ? selectorOf(shader) : null,
      inline, computed, isText: isText(el), colors: Array.from(seen).slice(0, 12),
      parent: { display: ps ? ps.display : 'block', flexDirection: ps ? ps.flexDirection : 'row', rect: p && p !== document.body ? rectOf(p) : null }
    };
  };

  const preview = (el, changes) => {
    if (!el) return null;
    // Removals first: removing a longhand after setting its shorthand would clear part of it.
    for (const k in changes) if (changes[k] === null || changes[k] === '') el.style.removeProperty(k);
    for (const k in changes) if (changes[k]) el.style.setProperty(k, changes[k]);
    return info(el);
  };

  let editing = null;
  const editText = (el, selector) => {
    if (!el || editing) return false;
    const original = el.innerHTML;
    editing = el;
    el.contentEditable = 'true';
    el.style.outline = 'none';
    el.style.cursor = 'text';
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const finish = (commit) => {
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('blur', onBlur);
      el.removeAttribute('contenteditable');
      el.style.removeProperty('outline');
      el.style.removeProperty('cursor');
      if (!el.getAttribute('style')) el.removeAttribute('style');
      editing = null;
      if (commit && el.innerHTML !== original) parent.postMessage({ dc: 'textCommit', selector, html: el.innerHTML }, '*');
      else {
        if (!commit) el.innerHTML = original;
        parent.postMessage({ dc: 'textCancel', selector }, '*');
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
    };
    const onBlur = () => finish(true);
    el.addEventListener('keydown', onKey);
    el.addEventListener('blur', onBlur);
    return true;
  };

  const find = (selector) => {
    try { return selectable(document.querySelector(selector)); } catch { return null; }
  };

  addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object' || !m.dc || !e.source) return;
    let data = null;
    if (m.dc === 'hit') data = info(pickAt(m.x - scrollX, m.y - scrollY));
    else if (m.dc === 'marquee') data = marquee(m.rect || { x: 0, y: 0, width: 0, height: 0 });
    else if (m.dc === 'query') data = info(find(m.selector));
    else if (m.dc === 'styles') data = styles(find(m.selector));
    else if (m.dc === 'preview') data = preview(find(m.selector), m.changes || {});
    else if (m.dc === 'attr') {
      const el = find(m.selector);
      if (el) { if (m.value === null) el.removeAttribute(m.name); else el.setAttribute(m.name, m.value); }
      data = !!el;
    }
    else if (m.dc === 'theme') {
      if (m.value === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
      data = true;
    }
    else if (m.dc === 'children') {
      const box = m.selector === 'body' ? document.body : find(m.selector);
      if (box) {
        const cs = getComputedStyle(box);
        data = {
          direction: /flex/.test(cs.display) && cs.flexDirection.indexOf('row') === 0 ? 'row' : 'column',
          items: Array.prototype.filter.call(box.children, (c) => selectable(c) === c).map((c) => ({ selector: selectorOf(c), rect: rectOf(c) }))
        };
      }
    }
    else if (m.dc === 'editText') data = editText(find(m.selector), m.selector);
    else if (m.dc === 'tree') data = Array.prototype.filter.call(document.body.children, (c) => selectable(c) === c).map((c) => tree(c, 0));
    else return;
    e.source.postMessage({ dc: 'reply', id: m.id, data }, '*');
  });

  const ready = () => parent.postMessage({ dc: 'ready' }, '*');
  if (document.readyState === 'complete') ready();
  else addEventListener('load', ready);
})();
`
