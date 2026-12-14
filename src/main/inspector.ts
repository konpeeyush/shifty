/**
 * Injected into every design/*.html response (never written to disk). It lets the app
 * hit-test, measure and outline elements inside the cross-origin artboard iframe via
 * postMessage, while the iframe itself keeps pointer-events: none.
 *
 * Messages in:  { dc: 'format', id, cmd, value } (while editing text) | { dc: 'hit', id, x, y } | { dc: 'query', id, selector } | { dc: 'tree', id }
 *               | { dc: 'styles', id, selector } | { dc: 'preview', id, selector, changes }
 *               | { dc: 'editText', id, selector } | { dc: 'marquee', id, rect }
 *               | { dc: 'links', id } | { dc: 'pins', id, items } | { dc: 'rects', id, selectors } (changed layers in Source control) | { dc: 'drop', id, x, y, exclude } (where a dragged layer lands)
 *               | { dc: 'layout', id } | { dc: 'smart', id, from, duration, easing } (Smart Animate)
 *               | { dc: 'hotspots', id, on } (Present: outline what's clickable)
 *               | { dc: 'vgeom', id, selector } | { dc: 'vitems', id, selectors } (outlines for Flatten and path operations)
 *               | { dc: 'refresh', id, html, tokens } (the file changed: patch the DOM in place)
 *               | { dc: 'view', visible, scale, animate, moving } (read by the shader runtime, see runtime/shaders.ts)
 * Messages out: { dc: 'reply', id, data } | { dc: 'ready' } (loaded, or refreshed in place)
 *               | { dc: 'textCommit', selector, html } | { dc: 'textCancel', selector }
 *               | { dc: 'navigate', ...interaction } (Present mode: a linked layer's trigger fired)
 *               | { dc: 'key', key } (Present mode: Esc / ← / → / Backspace pressed in the frame)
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

  // Shapes inside an inline SVG (an icon's paths, a drawn polygon) are layers of their own: the
  // canvas picks the <svg> first, the Layers panel and a double-click reach the shapes inside.
  const VECTOR = /^(g|path|circle|ellipse|rect|line|polyline|polygon|text)$/;
  const VECTOR_DEFS = /^(defs|marker|clippath|mask|pattern|symbol|lineargradient|radialgradient|filter)$/;
  const isVectorPart = (el) => {
    if (!el || !el.ownerSVGElement || !VECTOR.test(el.tagName.toLowerCase())) return false;
    for (let e = el.parentElement; e && e !== el.ownerSVGElement; e = e.parentElement) if (VECTOR_DEFS.test(e.tagName.toLowerCase())) return false;
    return true;
  };
  const VECTOR_NAMES = { g: 'Group', path: 'Path', circle: 'Circle', ellipse: 'Ellipse', rect: 'Rectangle', line: 'Line', polyline: 'Polyline', polygon: 'Polygon', text: 'Text' };
  // Shapes whose points the canvas edits.
  const EDITABLE = /^(path|polygon|polyline|line)$/;
  const vectorParts = (svg) => Array.prototype.filter.call(svg.querySelectorAll('*'), isVectorPart);
  /** The element whose points an edit changes: the shape itself, or the single editable shape of an SVG / group. */
  const editTarget = (el) => {
    if (!el) return null;
    if (EDITABLE.test(el.tagName.toLowerCase()) && isVectorPart(el)) return el;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'svg' && tag !== 'g') return null;
    const parts = vectorParts(el).filter((p) => EDITABLE.test(p.tagName.toLowerCase()));
    return parts.length === 1 ? parts[0] : null;
  };
  /** A matrix as [a, b, c, d, e, f], moved into document coordinates. */
  const matrixOf = (m) => (m ? [m.a, m.b, m.c, m.d, m.e + scrollX, m.f + scrollY] : [1, 0, 0, 1, scrollX, scrollY]);
  const num = (v) => Math.round(v * 1000) / 1000;
  /** Geometry of a shape for point editing and moving: its points in its own units and the matrix to the page. */
  const vectorGeom = (el) => {
    const t = editTarget(el) || (isVectorPart(el) ? el : null);
    if (!t) return null;
    const tag = t.tagName.toLowerCase();
    const g = { selector: selectorOf(t), tag, m: matrixOf(t.getScreenCTM()), pm: matrixOf(t.parentElement && t.parentElement.getScreenCTM ? t.parentElement.getScreenCTM() : null), transform: t.getAttribute('transform') || '' };
    if (tag === 'path') g.d = t.getAttribute('d') || '';
    else if (tag === 'polygon' || tag === 'polyline') g.points = t.getAttribute('points') || '';
    else if (tag === 'line') g.line = [num(t.x1.baseVal.value), num(t.y1.baseVal.value), num(t.x2.baseVal.value), num(t.y2.baseVal.value)];
    return g;
  };
  /**
   * A fill of url(#id) pointing at a linear or radial gradient: its kind, direction, stops and how
   * many elements in the document use it (a shared gradient isn't edited in place).
   */
  const gradientOf = (fill) => {
    const m = /url\(["']?#([^"')]+)["']?\)/.exec(fill || '');
    const g = m && document.getElementById(m[1]);
    const tag = g && g.tagName.toLowerCase();
    if (!g || (tag !== 'lineargradient' && tag !== 'radialgradient')) return undefined;
    const a = (n, d) => { const v = g.getAttribute(n); if (v === null || v === '') return d; return /%$/.test(v) ? parseFloat(v) / 100 : parseFloat(v); };
    const stops = Array.prototype.map.call(g.querySelectorAll('stop'), (st) => {
      const cs = getComputedStyle(st);
      const off = st.getAttribute('offset') || '0';
      return { at: Math.round((/%$/.test(off) ? parseFloat(off) : parseFloat(off) * 100) * 10) / 10, color: cs.stopColor, opacity: parseFloat(cs.stopOpacity) };
    });
    let uses = 0;
    const ref = '#' + m[1];
    document.querySelectorAll('[fill], [style*="fill"], [stroke], [style*="stroke"]').forEach((e) => {
      const f = (e.getAttribute('fill') || '') + (e.getAttribute('stroke') || '') + (e.getAttribute('style') || '');
      if (f.indexOf(ref + ')') >= 0 || f.indexOf(ref + '"') >= 0 || f.indexOf(ref + "'") >= 0) uses++;
    });
    return {
      id: m[1], selector: selectorOf(g), kind: tag === 'lineargradient' ? 'linear' : 'radial',
      userSpace: g.getAttribute('gradientUnits') === 'userSpaceOnUse',
      x1: a('x1', 0), y1: a('y1', 0), x2: a('x2', 1), y2: a('y2', 0), cx: a('cx', 0.5), cy: a('cy', 0.5), r: a('r', 0.5),
      stops: stops, uses: uses,
      // The <defs> it is alone in (removed with it)
      defs: g.parentElement && g.parentElement.tagName.toLowerCase() === 'defs' && g.parentElement.children.length === 1 ? selectorOf(g.parentElement) : undefined
    };
  };
  /** The shape (not a group) inside an SVG under a document point: a painted hit first, else the smallest box around it. */
  const partAt = (root, x, y) => {
    const painted = document.elementsFromPoint(x - scrollX, y - scrollY).find((e) => e !== root && root.contains(e) && isVectorPart(e) && e.tagName.toLowerCase() !== 'g');
    if (painted) return painted;
    let best = null, area = Infinity;
    for (const p of vectorParts(root)) {
      if (p.tagName.toLowerCase() === 'g') continue;
      const r = rectOf(p);
      const pad = 4;
      if (x >= r.x - pad && x <= r.x + r.width + pad && y >= r.y - pad && y <= r.y + r.height + pad && r.width * r.height < area) { best = p; area = r.width * r.height; }
    }
    return best;
  };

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
    if (isVectorPart(el)) return VECTOR_NAMES[tag] || tag;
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
    // Our own nodes (the shader runtime's twin canvas) aren't layers.
    if (el.hasAttribute && el.hasAttribute('data-shifty')) return null;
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

  // Prototype interaction of a layer (same rules as interactionOf in shared/types.ts).
  const pick = (v, all, d) => (all.indexOf(v) === -1 ? d : v);
  const linkOf = (el) => {
    const to = el.getAttribute('data-link');
    if (!to) return null;
    const g = (n) => el.getAttribute(n);
    const tr = g('data-transition');
    return {
      to,
      trigger: pick(g('data-trigger'), ['click', 'hover', 'press', 'delay'], 'click'),
      delay: Math.max(0, Number(g('data-delay')) || 800),
      overlay: g('data-open') === 'overlay',
      position: pick(g('data-position'), ['center', 'bottom', 'top', 'left', 'right'], 'center'),
      transition: tr === 'slide' ? 'push' : pick(tr, ['instant', 'dissolve', 'push', 'move-in', 'smart'], 'instant'),
      direction: pick(g('data-direction'), ['right', 'left', 'bottom', 'top'], 'right'),
      duration: Math.max(0, Number(g('data-duration')) || 300),
      easing: pick(g('data-easing'), ['ease-out', 'ease-in-out', 'ease-in', 'linear', 'spring'], 'ease-out')
    };
  };

  // Rotation from the rotate property (what the inspector writes); other transforms are left alone.
  const rotationOf = (cs) => {
    const m = /^(-?[\d.]+)(deg|turn|rad|grad)$/.exec((cs.rotate || 'none').trim());
    if (!m) return 0;
    const v = parseFloat(m[1]);
    return m[2] === 'turn' ? v * 360 : m[2] === 'rad' ? (v * 180) / Math.PI : m[2] === 'grad' ? v * 0.9 : v;
  };
  // The border box before rotation: the rotated box is centred on it (transform-origin: center).
  const boxOf = (el, r, rotation) => {
    const rect = { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };
    if (!rotation) return rect;
    const w = el.offsetWidth || r.width, h = el.offsetHeight || r.height;
    return { x: rect.x + rect.width / 2 - w / 2, y: rect.y + rect.height / 2 - h / 2, width: w, height: h };
  };
  const layoutOf = (el, cs) => {
    if (!/flex/.test(cs.display)) return null;
    const row = cs.flexDirection.indexOf('row') === 0;
    const n = (v) => parseFloat(v) || 0;
    return {
      direction: row ? 'row' : 'column',
      padding: [n(cs.paddingTop), n(cs.paddingRight), n(cs.paddingBottom), n(cs.paddingLeft)],
      gap: n(row ? cs.columnGap : cs.rowGap),
      spread: /space-(between|around|evenly)/.test(cs.justifyContent)
    };
  };

  const info = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const html = el.outerHTML;
    const parent = el.parentElement && el.parentElement !== document.body ? el.parentElement : null;
    const inst = el.closest('[data-component]');
    const rotation = rotationOf(cs);
    const set = (v) => !!v && v !== 'auto';
    return {
      instance: inst ? { name: inst.getAttribute('data-component'), selector: selectorOf(inst) } : null,
      link: linkOf(el),
      fixed: pick(el.getAttribute('data-fixed'), ['top', 'bottom'], null),
      parentRect: parent ? rectOf(parent) : null,
      parentAuto: !!el.parentElement && /flex|grid/.test(getComputedStyle(el.parentElement).display),
      parentStatic: !!parent && getComputedStyle(parent).position === 'static',
      isText: isText(el),
      absolute: /^(absolute|fixed)$/.test(cs.position),
      locked: isLocked(el),
      sizing: { width: sizing(el, 'width'), height: sizing(el, 'height') },
      selector: selectorOf(el),
      path: pathOf(el),
      name: nameOf(el),
      tag: el.tagName.toLowerCase(),
      rect: { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height },
      rotation,
      box: boxOf(el, r, rotation),
      anchors: { right: set(el.style.right) && !set(el.style.left), bottom: set(el.style.bottom) && !set(el.style.top) },
      layout: layoutOf(el, cs),
      html: html.length > HTML_LIMIT ? html.slice(0, HTML_LIMIT) + '…' : html,
      childCount: el.tagName.toLowerCase() === 'svg' ? 0 : Array.prototype.filter.call(el.children, (c) => !c.hasAttribute('data-shifty')).length,
      vectorPart: isVectorPart(el) || undefined,
      vectorEditable: !!editTarget(el) || undefined
    };
  };

  // Where a dragged layer would land at a point: the deepest container under it that is not one of
  // the dragged layers (or inside one), except near a nested container's edge (then its parent).
  // On the frame's background: its single root layer, else <body>.
  const LEAF = /^(img|svg|input|textarea|select|br|hr|video|canvas|iframe)$/;
  // Shapes (and the plain rectangles drawn before shapes were marked) never receive children.
  const isShape = (el) => el.hasAttribute('data-shape') || (el.getAttribute('layer-name') === 'Rectangle' && !el.children.length);
  const isContainer = (el) => !isText(el) && !LEAF.test(el.tagName.toLowerCase()) && !isShape(el);
  // Where left / top of an absolute child of el are measured from: its nearest positioned
  // ancestor's padding box (el itself when positioned), else the document.
  const containingOf = (el) => {
    let c = el;
    while (c && c !== document.documentElement && getComputedStyle(c).position === 'static') c = c.parentElement;
    if (!c || c === document.documentElement) return { x: 0, y: 0 };
    const r = c.getBoundingClientRect();
    return { x: r.left + scrollX + c.clientLeft, y: r.top + scrollY + c.clientTop };
  };
  const childrenOf = (box) => Array.prototype.filter.call(box.children, (c) => selectable(c) === c).map((c) => ({ selector: selectorOf(c), rect: rectOf(c) }));
  const dropTarget = (x, y, exclude) => {
    const skip = (el) => exclude.some((s) => { const e = find(s); return e && (e === el || e.contains(el)); });
    let target = null;
    for (const raw of document.elementsFromPoint(x, y)) {
      const el = selectable(raw);
      if (!el || skip(el) || !isContainer(el)) continue;
      if (getComputedStyle(el).display === 'none') continue;
      target = el;
      break;
    }
    // Near the edge of a nested container (along its parent's flow) the layer goes beside it, not into
    // it: only the middle of a child row or card accepts children, so siblings stay easy to reorder.
    while (target) {
      const p = target.parentElement && selectable(target.parentElement);
      if (!p || p === target || p === document.body || skip(p) || !isContainer(p)) break;
      const pcs = getComputedStyle(p);
      if (!/flex|grid/.test(pcs.display)) break;
      const row = /flex/.test(pcs.display) && pcs.flexDirection.indexOf('row') === 0;
      const b = target.getBoundingClientRect();
      const size = row ? b.width : b.height;
      const off = row ? x - b.left : y - b.top;
      const band = Math.min(size * 0.25, 24);
      if (off > band && off < size - band) break;
      target = p;
    }
    if (!target) {
      const roots = Array.prototype.filter.call(document.body.children, (c) => selectable(c) === c && !skip(c));
      target = roots.length === 1 && isContainer(roots[0]) ? roots[0] : document.body;
    }
    const cs = getComputedStyle(target);
    const r = target === document.body ? { x: 0, y: 0, width: innerWidth, height: Math.max(innerHeight, document.documentElement.scrollHeight) } : rectOf(target);
    return {
      parent: target === document.body ? 'body' : selectorOf(target),
      rect: r,
      flex: /flex/.test(cs.display),
      direction: /flex/.test(cs.display) && cs.flexDirection.indexOf('row') === 0 ? 'row' : 'column',
      items: childrenOf(target),
      cb: containingOf(target)
    };
  };

  const tree = (el, depth) => {
    const kids = [];
    const text = isText(el);
    const vectorBox = el.tagName.toLowerCase() === 'svg' || (isVectorPart(el) && el.tagName.toLowerCase() === 'g');
    if (depth < MAX_DEPTH && vectorBox) {
      for (const c of Array.prototype.slice.call(el.children, 0, MAX_CHILDREN)) if (isVectorPart(c)) kids.push(tree(c, depth + 1));
    } else if (depth < MAX_DEPTH && !text && !isVectorPart(el)) {
      for (const c of Array.prototype.slice.call(el.children, 0, MAX_CHILDREN)) {
        if (selectable(c) === c) kids.push(tree(c, depth + 1));
      }
    }
    const cs = getComputedStyle(el);
    const flex = /flex/.test(cs.display);
    return {
      selector: selectorOf(el), name: nameOf(el), tag: el.tagName.toLowerCase(), text, hidden: cs.display === 'none',
      locked: el.hasAttribute('data-locked'), component: el.getAttribute('data-component') || undefined,
      layout: flex && !text ? (cs.flexDirection.indexOf('row') === 0 ? 'row' : 'column') : undefined,
      absolute: cs.position === 'absolute' || undefined,
      fixed: cs.position === 'fixed' || cs.position === 'sticky' || undefined,
      clipped: (cs.overflow !== 'visible' && el.tagName.toLowerCase() !== 'svg') || undefined,
      link: el.hasAttribute('data-link') || undefined,
      shader: Array.prototype.some.call(el.children, (c) => c.tagName.toLowerCase() === 'canvas' && c.hasAttribute('data-shader')) || undefined,
      content: text && el.hasAttribute('layer-name') ? (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120) : undefined,
      children: kids
    };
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
    'line-height', 'letter-spacing', 'text-align', 'rotate', 'transform', 'flex-grow', 'align-self', 'z-index',
    'background-size', 'background-position', 'background-repeat', 'min-width', 'max-width', 'min-height', 'max-height',
    'aspect-ratio', 'right', 'bottom', 'scale', 'border-right-color', 'text-decoration-line', 'text-transform', 'font-style',
    'white-space', 'text-overflow', '-webkit-line-clamp', 'text-shadow', 'object-fit', 'object-position', 'cursor', 'user-select', 'fill'];
  // Attributes the Element and Image sections edit.
  const ATTRS = ['href', 'target', 'rel', 'src', 'alt', 'title', 'placeholder', 'type', 'aria-label', 'value', 'name'];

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
    const attrs = {};
    ATTRS.forEach((n) => { if (el.hasAttribute(n)) attrs[n] = el.getAttribute(n); });
    const shader = Array.prototype.find.call(el.children, (c) => c.tagName.toLowerCase() === 'canvas' && c.hasAttribute('data-shader'));
    // An SVG or a shape in one: the paint of every shape it draws (what Fill / Stroke change).
    const tagName = el.tagName.toLowerCase();
    const vector = tagName === 'svg' || isVectorPart(el)
      ? (tagName === 'svg' || tagName === 'g' ? vectorParts(el) : [el]).filter((p) => p.tagName.toLowerCase() !== 'g').slice(0, 200).map((p) => {
          const ps = getComputedStyle(p);
          const own = (n) => p.style.getPropertyValue(n) || p.getAttribute(n) || '';
          return {
            selector: selectorOf(p), fill: ps.fill, stroke: ps.stroke, strokeWidth: parseFloat(ps.strokeWidth) || 0,
            ownFill: own('fill'), ownStroke: own('stroke'), ownStrokeWidth: own('stroke-width'),
            linecap: ps.strokeLinecap, linejoin: ps.strokeLinejoin,
            dasharray: ps.strokeDasharray === 'none' ? '' : ps.strokeDasharray, dashoffset: parseFloat(ps.strokeDashoffset) || 0,
            gradient: gradientOf(ps.fill)
          };
        })
      : undefined;
    // An <svg>: how its drawing maps to its box, and the box of what it draws (Fit to content).
    let svgInfo;
    if (tagName === 'svg') {
      let bbox = null;
      try { const b = el.getBBox(); bbox = { x: num(b.x), y: num(b.y), width: num(b.width), height: num(b.height) }; } catch (e) { bbox = null; }
      svgInfo = { viewBox: el.getAttribute('viewBox'), par: el.getAttribute('preserveAspectRatio'), bbox: bbox };
    }
    return {
      vector, svg: svgInfo,
      data, attrs, shaderChild: shader ? selectorOf(shader) : null,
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
      else if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        // Restyle the selected words: B / I / U, and shift-X for strikethrough.
        const cmd = e.code === 'KeyB' ? 'bold' : e.code === 'KeyI' ? 'italic' : e.code === 'KeyU' ? 'underline' : e.shiftKey && e.code === 'KeyX' ? 'strikeThrough' : null;
        if (cmd) { e.preventDefault(); formatText(cmd); }
      }
    };
    const onBlur = () => finish(true);
    el.addEventListener('keydown', onKey);
    el.addEventListener('blur', onBlur);
    return true;
  };

  // Formatting inside the text being edited (spans: bold, italic, underline, strike, colour, link).
  // Inline styles, not <b>/<font>, so the result reads like the rest of the design.
  const formatText = (cmd, value) => {
    if (!editing) return false;
    document.execCommand('styleWithCSS', false, cmd !== 'bold' && cmd !== 'italic');
    if (cmd === 'link') {
      if (value) document.execCommand('createLink', false, value);
      else document.execCommand('unlink', false);
    } else document.execCommand(cmd, false, value || undefined);
    return true;
  };

  // ---------- outlines for Flatten and the path operations (#28) ----------
  const KAPPA = 0.5522847498;
  const n2 = (v) => Math.round(v * 1000) / 1000;
  /** A box with corner radii [[rx, ry] top-left, top-right, bottom-right, bottom-left] as path data. */
  const roundRectD = (x, y, w, h, r) => {
    let k = 1;
    const fit = (len, a, b) => { if (a + b > len && a + b > 0) k = Math.min(k, len / (a + b)); };
    fit(w, r[0][0], r[1][0]); fit(w, r[3][0], r[2][0]); fit(h, r[0][1], r[3][1]); fit(h, r[1][1], r[2][1]);
    const c = r.map((q) => [q[0] * k, q[1] * k]);
    const P = (a, b) => n2(a) + ' ' + n2(b);
    // Sides the corners use up completely get no line (a circle is four curves).
    const L = (len, a, b) => (len - a - b > 1e-6 ? 'L' : '');
    let d = 'M' + P(x + c[0][0], y);
    if (L(w, c[0][0], c[1][0])) d += 'L' + P(x + w - c[1][0], y);
    if (c[1][0] || c[1][1]) d += 'C' + P(x + w - c[1][0] * (1 - KAPPA), y) + ' ' + P(x + w, y + c[1][1] * (1 - KAPPA)) + ' ' + P(x + w, y + c[1][1]);
    if (L(h, c[1][1], c[2][1])) d += 'L' + P(x + w, y + h - c[2][1]);
    if (c[2][0] || c[2][1]) d += 'C' + P(x + w, y + h - c[2][1] * (1 - KAPPA)) + ' ' + P(x + w - c[2][0] * (1 - KAPPA), y + h) + ' ' + P(x + w - c[2][0], y + h);
    if (L(w, c[3][0], c[2][0])) d += 'L' + P(x + c[3][0], y + h);
    if (c[3][0] || c[3][1]) d += 'C' + P(x + c[3][0] * (1 - KAPPA), y + h) + ' ' + P(x, y + h - c[3][1] * (1 - KAPPA)) + ' ' + P(x, y + h - c[3][1]);
    if (L(h, c[0][1], c[3][1])) d += 'L' + P(x, y + c[0][1]);
    if (c[0][0] || c[0][1]) d += 'C' + P(x, y + c[0][1] * (1 - KAPPA)) + ' ' + P(x + c[0][0] * (1 - KAPPA), y) + ' ' + P(x + c[0][0], y);
    return d + 'Z';
  };
  const ellipseD = (cx, cy, rx, ry) => {
    const P = (a, b) => n2(a) + ' ' + n2(b);
    const kx = rx * KAPPA, ky = ry * KAPPA;
    return 'M' + P(cx + rx, cy) +
      'C' + P(cx + rx, cy + ky) + ' ' + P(cx + kx, cy + ry) + ' ' + P(cx, cy + ry) +
      'C' + P(cx - kx, cy + ry) + ' ' + P(cx - rx, cy + ky) + ' ' + P(cx - rx, cy) +
      'C' + P(cx - rx, cy - ky) + ' ' + P(cx - kx, cy - ry) + ' ' + P(cx, cy - ry) +
      'C' + P(cx + kx, cy - ry) + ' ' + P(cx + rx, cy - ky) + ' ' + P(cx + rx, cy) + 'Z';
  };
  /** A shape inside an SVG as path data in its own units (rectangles and ellipses as curves). */
  const shapeD = (t) => {
    const tag = t.tagName.toLowerCase();
    if (tag === 'path') return t.getAttribute('d') || '';
    if (tag === 'line') return 'M' + n2(t.x1.baseVal.value) + ' ' + n2(t.y1.baseVal.value) + 'L' + n2(t.x2.baseVal.value) + ' ' + n2(t.y2.baseVal.value);
    if (tag === 'polygon' || tag === 'polyline') {
      const pts = Array.prototype.map.call(t.points, (p) => n2(p.x) + ' ' + n2(p.y));
      return pts.length ? 'M' + pts.join('L') + (tag === 'polygon' ? 'Z' : '') : '';
    }
    let b;
    try { b = t.getBBox(); } catch { return null; }
    if (tag === 'circle' || tag === 'ellipse') return ellipseD(b.x + b.width / 2, b.y + b.height / 2, b.width / 2, b.height / 2);
    if (tag === 'rect') {
      const cs = getComputedStyle(t);
      let rx = cs.rx === 'auto' ? NaN : parseFloat(cs.rx), ry = cs.ry === 'auto' ? NaN : parseFloat(cs.ry);
      if (isNaN(rx)) rx = isNaN(ry) ? 0 : ry;
      if (isNaN(ry)) ry = rx;
      return roundRectD(b.x, b.y, b.width, b.height, [[rx, ry], [rx, ry], [rx, ry], [rx, ry]]);
    }
    return null;
  };
  /** A CSS corner radius ("8px", "50%", "8px 4px") as [rx, ry] for a w × h box. */
  const cornerOf = (v, w, h) => {
    const parts = String(v || '0').trim().split(/\s+/);
    const one = (s, len) => (/%$/.test(s) ? (parseFloat(s) / 100) * len : parseFloat(s) || 0);
    return [one(parts[0], w), one(parts[1] || parts[0], h)];
  };
  const outerSvg = (el) => { let s = el.ownerSVGElement; while (s && s.ownerSVGElement) s = s.ownerSVGElement; return s; };
  const docIndex = (el) => Array.prototype.indexOf.call(document.getElementsByTagName('*'), el);
  /** Where a layer sits: its box, unrotated size and centre, and what its left / top are measured from. */
  const layerOf = (el) => {
    const cs = getComputedStyle(el);
    const r = rectOf(el);
    // An <svg> has no offset size; its CSS box is its client size (unrotated, like offsetWidth).
    const svg = el instanceof SVGElement;
    const box = { width: svg ? el.clientWidth || r.width : el.offsetWidth, height: svg ? el.clientHeight || r.height : el.offsetHeight };
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const absolute = cs.position === 'absolute' || cs.position === 'fixed';
    const left = parseFloat(cs.left), top = parseFloat(cs.top);
    return {
      selector: selectorOf(el), rect: r, absolute, order: docIndex(el),
      origin: absolute && isFinite(left) && isFinite(top) ? { x: cx - box.width / 2 - left, y: cy - box.height / 2 - top } : null
    };
  };
  const svgPaint = (t) => {
    const cs = getComputedStyle(t);
    return { fill: cs.fill, fillOpacity: cs.fillOpacity, fillRule: cs.fillRule, stroke: cs.stroke, strokeWidth: parseFloat(cs.strokeWidth) || 0, strokeOpacity: cs.strokeOpacity, linecap: cs.strokeLinecap, linejoin: cs.strokeLinejoin, dasharray: cs.strokeDasharray === 'none' ? '' : cs.strokeDasharray, opacity: cs.opacity, nonScaling: cs.vectorEffect === 'non-scaling-stroke' };
  };
  const attrsOfEl = (t) => { const o = {}; for (const a of Array.prototype.slice.call(t.attributes)) o[a.name] = a.value; return o; };
  /**
   * The outlines of the selected layers, for Flatten and the path operations: each shape's path
   * data in its own units, its matrix to the page and its paint. Shapes inside an SVG, whole SVGs
   * (every shape in them) and drawn rectangles, ellipses and lines (CSS boxes) count; null for
   * anything else.
   */
  const vectorItems = (selectors) => selectors.map((sel) => {
    let el = null;
    try { el = document.querySelector(sel); } catch { el = null; }
    if (!el) return null;
    const tag = el.tagName.toLowerCase();
    const SHAPE = /^(path|circle|ellipse|rect|line|polyline|polygon)$/;
    if (tag === 'svg' || isVectorPart(el)) {
      const root = tag === 'svg' && !el.ownerSVGElement ? el : outerSvg(el);
      if (!root) return null;
      const shapes = SHAPE.test(tag) ? [el] : vectorParts(el).filter((p) => SHAPE.test(p.tagName.toLowerCase()));
      const items = shapes.filter((t) => getComputedStyle(t).display !== 'none').map((t) => ({
        selector: selectorOf(t), tag: t.tagName.toLowerCase(), d: shapeD(t), m: matrixOf(t.getScreenCTM()),
        pm: matrixOf(t.parentElement && t.parentElement.getScreenCTM ? t.parentElement.getScreenCTM() : null),
        paint: svgPaint(t), attrs: attrsOfEl(t), order: docIndex(t)
      })).filter((it) => it.d);
      return { kind: 'svg', whole: el === root, root: selectorOf(root), layer: layerOf(root), rootData: { shape: root.getAttribute('data-shape') }, items };
    }
    if (!isShape(el)) return null;
    const cs = getComputedStyle(el);
    const w = el.offsetWidth, h = el.offsetHeight;
    const r = rectOf(el);
    let ang = 0;
    const rot = /(-?[\d.]+)deg/.exec(cs.rotate || '');
    if (rot) ang += parseFloat(rot[1]) * Math.PI / 180;
    const tm = /matrix\(([^)]+)\)/.exec(cs.transform || '');
    if (tm) { const v = tm[1].split(',').map(Number); ang += Math.atan2(v[1], v[0]); }
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map((v) => cornerOf(v, w, h));
    const bw = parseFloat(cs.borderTopWidth) || 0;
    const paint = {
      fill: cs.backgroundColor, fillOpacity: '1', fillRule: 'nonzero',
      stroke: bw && cs.borderTopStyle !== 'none' ? cs.borderTopColor : 'none', strokeWidth: bw, strokeOpacity: '1',
      linecap: 'butt', linejoin: 'miter', dasharray: '', opacity: cs.opacity, nonScaling: false
    };
    const item = { selector: selectorOf(el), tag: 'div', d: roundRectD(0, 0, w, h, radii), m: [cos, sin, -sin, cos, cx - cos * w / 2 + sin * h / 2, cy - sin * w / 2 - cos * h / 2], paint, order: docIndex(el) };
    return { kind: 'box', whole: true, root: item.selector, layer: layerOf(el), rootData: { shape: el.getAttribute('data-shape') }, items: [item] };
  });

  const find = (selector) => {
    try {
      const el = document.querySelector(selector);
      return isVectorPart(el) ? el : selectable(el);
    } catch { return null; }
  };

  const snippetOf = (el) => (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);

  // Comment pins: the layer each comment points at. If the selector now hits a different layer
  // (the design changed), find it again by its layer path, then by its text.
  const pins = (items) => items.map((it) => {
    if (!it.selector) return { id: it.id, rect: null, selector: null, found: true };
    const same = (el) => !!el && (!it.path || pathOf(el) === it.path || (!!it.snippet && snippetOf(el) === it.snippet));
    let el = find(it.selector);
    if (!same(el)) {
      const all = Array.prototype.filter.call(document.body.querySelectorAll('*'), (e) => selectable(e) === e);
      el = (it.path && all.find((e) => pathOf(e) === it.path)) || (it.snippet && all.find((e) => isText(e) && snippetOf(e) === it.snippet)) || null;
    }
    return el
      ? { id: it.id, rect: rectOf(el), selector: selectorOf(el), path: pathOf(el), snippet: isText(el) ? snippetOf(el) : it.snippet, found: true }
      : { id: it.id, rect: null, selector: it.selector, found: false };
  });

  // Present mode (the frame is loaded with ?present): triggers on linked layers ask the app to
  // navigate; clicks elsewhere flash what's clickable; data-fixed layers stay put while scrolling.
  const PRESENT = /[?&]present\b/.test(location.search);
  if (PRESENT) {
    const st = document.createElement('style');
    st.textContent = '[data-link]:not([data-trigger="delay"]) { cursor: pointer; }' +
      'html { scrollbar-width: none; } html::-webkit-scrollbar { display: none; }' +
      '.__shifty-hint { position: fixed; z-index: 2147483647; pointer-events: none; border-radius: 4px; background: rgba(13,153,255,.18); box-shadow: 0 0 0 2px rgba(13,153,255,.85); animation: __shifty-hint 900ms ease-out forwards; }' +
      '@keyframes __shifty-hint { 0%, 55% { opacity: 1; } 100% { opacity: 0; } }' +
      'html.__shifty-hot [data-link]:not([data-trigger="delay"]) { outline: 2px solid rgba(13,153,255,.55) !important; outline-offset: -2px !important; transition: outline-color 120ms; }' +
      'html.__shifty-hot [data-link]:not([data-trigger="delay"]):hover { outline-color: rgba(13,153,255,1) !important; }';
    document.head.appendChild(st);
    const target = (e) => e.target && e.target.closest && e.target.closest('[data-link]');
    const fire = (el) => parent.postMessage(Object.assign({ dc: 'navigate' }, linkOf(el)), '*');
    const hint = () => {
      document.querySelectorAll('[data-link]').forEach((el) => {
        if (linkOf(el).trigger === 'delay') return;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const d = document.createElement('div');
        d.className = '__shifty-hint';
        d.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
        document.body.appendChild(d);
        setTimeout(() => d.remove(), 950);
      });
    };
    addEventListener('click', (e) => {
      const el = target(e);
      e.preventDefault();
      if (!el) return hint();
      if (linkOf(el).trigger === 'click') fire(el);
    }, true);
    addEventListener('pointerdown', (e) => {
      const el = target(e);
      if (el && linkOf(el).trigger === 'press') fire(el);
    }, true);
    // Focus is in the frame after a click: hand Present's keys to the app.
    addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !/^(Escape|ArrowLeft|ArrowRight|Backspace)$/.test(e.key)) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
      e.preventDefault();
      parent.postMessage({ dc: 'key', key: e.key }, '*');
    }, true);
    addEventListener('mouseover', (e) => {
      const el = target(e);
      if (el && linkOf(el).trigger === 'hover' && !(e.relatedTarget && el.contains(e.relatedTarget))) fire(el);
    }, true);
    const start = () => {
      // Fixed layers only matter when the frame scrolls in its viewport.
      const H = document.documentElement.scrollHeight;
      if (H <= innerHeight + 1) return;
      document.querySelectorAll('[data-fixed]').forEach((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (cs.position === 'static' || cs.position === 'relative') {
          const ph = document.createElement('div');
          ph.style.cssText = 'flex: none; width:' + r.width + 'px; height:' + r.height + 'px; margin:' + cs.margin;
          el.parentNode.insertBefore(ph, el);
        }
        const top = el.getAttribute('data-fixed') === 'top';
        Object.assign(el.style, { position: 'fixed', left: r.left + 'px', width: r.width + 'px', right: 'auto', margin: '0', zIndex: '1000' });
        if (top) Object.assign(el.style, { top: r.top + scrollY + 'px', bottom: 'auto' });
        else Object.assign(el.style, { top: 'auto', bottom: Math.max(0, H - (r.bottom + scrollY)) + 'px' });
      });
    };
    if (document.readyState === 'complete') start();
    else addEventListener('load', start);
    // Delay triggers count from when the screen is shown (after "ready"), not from loading.
    window.__shiftyDelays = () => document.querySelectorAll('[data-link][data-trigger="delay"]').forEach((el) => setTimeout(() => fire(el), linkOf(el).delay));
  }

  // Smart Animate: layers are matched by layer-name (or their path when a name repeats).
  const smartLayers = () => {
    const els = Array.prototype.slice.call(document.body.querySelectorAll('[layer-name]'));
    const count = {};
    els.forEach((el) => { const n = el.getAttribute('layer-name'); count[n] = (count[n] || 0) + 1; });
    // The frame's root always matches the other frame's root, so unmatched layers fade in on it
    // (instead of the whole screen fading).
    const root = document.body.firstElementChild;
    return els.map((el) => ({ el, key: el === root ? '__root' : count[el.getAttribute('layer-name')] === 1 ? el.getAttribute('layer-name') : pathOf(el) }));
  };
  const smartLayout = () => {
    const out = {};
    smartLayers().forEach(({ el, key }) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      out[key] = { x: r.left, y: r.top, w: r.width, h: r.height, o: cs.opacity, bg: cs.backgroundColor, c: cs.color, br: cs.borderRadius };
    });
    return out;
  };
  // Starts the new frame where the old one's matching layers were, then animates them home.
  const smartPlay = (from, duration, easing) => {
    const now = smartLayers().map((l) => {
      const r = l.el.getBoundingClientRect();
      const cs = getComputedStyle(l.el);
      return Object.assign(l, { r, cs: { o: cs.opacity, bg: cs.backgroundColor, c: cs.color, br: cs.borderRadius } });
    });
    const moved = new Set();
    const fresh = new Set();
    now.forEach((l) => {
      const a = from[l.key];
      if (!a) return fresh.add(l.el);
      const same = Math.abs(a.x - l.r.left) < 0.5 && Math.abs(a.y - l.r.top) < 0.5 && Math.abs(a.w - l.r.width) < 0.5 && Math.abs(a.h - l.r.height) < 0.5;
      if (!same || a.o !== l.cs.o || a.bg !== l.cs.bg || a.c !== l.cs.c || a.br !== l.cs.br) moved.add(l.el);
    });
    const outer = (el, set) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (set.has(p) || moved.has(p)) return false; return true; };
    const anim = [];
    now.forEach((l) => {
      const el = l.el;
      const keep = { transform: el.style.transform, transformOrigin: el.style.transformOrigin, transition: el.style.transition, opacity: el.style.opacity, backgroundColor: el.style.backgroundColor, color: el.style.color, borderRadius: el.style.borderRadius };
      if (moved.has(el) && outer(el, moved)) {
        const a = from[l.key];
        const sx = l.r.width ? a.w / l.r.width : 1;
        const sy = l.r.height ? a.h / l.r.height : 1;
        el.style.transition = 'none';
        el.style.transformOrigin = '0 0';
        el.style.transform = 'translate(' + (a.x - l.r.left) + 'px,' + (a.y - l.r.top) + 'px) scale(' + sx + ',' + sy + ') ' + (keep.transform || '');
        el.style.opacity = a.o;
        if (a.bg !== l.cs.bg) el.style.backgroundColor = a.bg;
        if (a.c !== l.cs.c) el.style.color = a.c;
        if (a.br !== l.cs.br) el.style.borderRadius = a.br;
        anim.push([el, keep]);
      } else if (fresh.has(el) && outer(el, fresh)) {
        el.style.transition = 'none';
        el.style.opacity = '0';
        anim.push([el, keep]);
      }
    });
    void document.body.offsetWidth;
    requestAnimationFrame(() => {
      const t = duration + 'ms ' + easing;
      anim.forEach(([el, keep]) => {
        el.style.transition = ['transform', 'opacity', 'background-color', 'color', 'border-radius'].map((p) => p + ' ' + t).join(', ');
        el.style.transform = keep.transform;
        el.style.opacity = keep.opacity;
        el.style.backgroundColor = keep.backgroundColor;
        el.style.color = keep.color;
        el.style.borderRadius = keep.borderRadius;
      });
      setTimeout(() => anim.forEach(([el, keep]) => { el.style.transition = keep.transition; el.style.transformOrigin = keep.transformOrigin; }), duration + 60);
    });
  };

  // ---------- refresh: the file changed on disk; patch the DOM instead of reloading the frame ----------
  // Layers keep their identity (shader fills keep running, scroll and selection survive, no white
  // flash). Elements with the same data-node id are matched by id, the rest by position and tag.
  const OURS = (n) => n.nodeType === 1 && (n.hasAttribute('data-shifty') || (n.className && String(n.className).indexOf('__shifty') === 0));
  const keyOf = (n) => (n.nodeType === 1 && n.getAttribute('data-node')) || null;
  const alike = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName;
  const morphAttrs = (from, to) => {
    for (const a of Array.prototype.slice.call(from.attributes)) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
    for (const a of Array.prototype.slice.call(to.attributes)) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
  };
  // A script parsed by DOMParser never runs; a fresh element with the same attributes does.
  const freshNode = (n) => {
    if (n.nodeType === 1 && n.nodeName === 'SCRIPT') {
      const s = document.createElement('script');
      for (const a of Array.prototype.slice.call(n.attributes)) s.setAttribute(a.name, a.value);
      s.textContent = n.textContent;
      return s;
    }
    return document.importNode(n, true);
  };
  const morphNode = (from, to) => {
    if (from.nodeType !== 1) { if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue; return; }
    if (from.isEqualNode(to)) return;
    morphAttrs(from, to);
    if (from.nodeName === 'TEXTAREA' || from.nodeName === 'STYLE' || from.nodeName === 'SCRIPT') {
      if (from.textContent !== to.textContent) from.textContent = to.textContent;
      return;
    }
    morphChildren(from, to);
  };
  const morphChildren = (from, to) => {
    const olds = Array.prototype.filter.call(from.childNodes, (n) => !OURS(n));
    const news = Array.prototype.filter.call(to.childNodes, (n) => !OURS(n));
    const newKeys = new Set(news.map(keyOf).filter(Boolean));
    const byKey = new Map();
    olds.forEach((n) => { const k = keyOf(n); if (k && !byKey.has(k)) byKey.set(k, n); });
    const used = new Set();
    const result = news.map((nn) => {
      let match = null;
      const k = keyOf(nn);
      if (k) { const o = byKey.get(k); if (o && !used.has(o)) match = o; }
      else match = olds.find((o) => !used.has(o) && alike(o, nn) && !(keyOf(o) && newKeys.has(keyOf(o)))) || null;
      if (match) { used.add(match); morphNode(match, nn); return match; }
      return freshNode(nn);
    });
    olds.forEach((o) => { if (!used.has(o)) from.removeChild(o); });
    // Put everything in the new order, leaving our own nodes (the inspector script, hints) where they are.
    let prev = null;
    result.forEach((n) => {
      let at = prev ? prev.nextSibling : from.firstChild;
      while (at && OURS(at)) at = at.nextSibling;
      if (at !== n) from.insertBefore(n, at);
      prev = n;
    });
  };
  // tokens.css changed: load it again next to the old sheet, then drop the old one (no flash).
  const restyle = () => {
    document.querySelectorAll('link[rel="stylesheet"]').forEach((old) => {
      const fresh = old.cloneNode();
      const base = old.href.replace(/[?&]__r=\d+/, '');
      fresh.href = base + (base.indexOf('?') === -1 ? '?' : '&') + '__r=' + Date.now();
      fresh.addEventListener('load', () => old.remove());
      fresh.addEventListener('error', () => fresh.remove());
      old.parentNode.insertBefore(fresh, old.nextSibling);
    });
  };
  const refresh = async (what) => {
    if (editing || PRESENT) return false;
    if (what.html !== false) {
      const res = await fetch(location.pathname + '?__r=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return false;
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      morphChildren(document.head, doc.head);
      morphAttrs(document.body, doc.body);
      morphChildren(document.body, doc.body);
    }
    if (what.tokens) restyle();
    return true;
  };

  addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object' || !m.dc || !e.source) return;
    if (m.dc === 'refresh') {
      const src = e.source;
      refresh(m).then((ok) => {
        src.postMessage({ dc: 'reply', id: m.id, data: ok }, '*');
        if (ok) parent.postMessage({ dc: 'ready' }, '*');
      }, () => src.postMessage({ dc: 'reply', id: m.id, data: false }, '*'));
      return;
    }
    let data = null;
    if (m.dc === 'hit') data = info(pickAt(m.x - scrollX, m.y - scrollY));
    else if (m.dc === 'marquee') data = marquee(m.rect || { x: 0, y: 0, width: 0, height: 0 });
    else if (m.dc === 'query') data = info(find(m.selector));
    else if (m.dc === 'styles') data = styles(find(m.selector));
    else if (m.dc === 'preview') data = preview(find(m.selector), m.changes || {});
    else if (m.dc === 'attr') {
      // The exact element (it may be a part inside a layer, e.g. a shape's <polygon>).
      let el = null;
      try { el = document.querySelector(m.selector); } catch { el = null; }
      if (el) { if (m.value === null) el.removeAttribute(m.name); else el.setAttribute(m.name, m.value); }
      data = !!el;
    }
    else if (m.dc === 'vgeom') data = vectorGeom(find(m.selector));
    else if (m.dc === 'vitems') data = vectorItems(Array.isArray(m.selectors) ? m.selectors : []);
    else if (m.dc === 'part') {
      const root = find(m.selector);
      const svg = root && (root.tagName.toLowerCase() === 'svg' ? root : root.ownerSVGElement);
      data = svg ? info(partAt(svg, m.x, m.y)) : null;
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
    else if (m.dc === 'drop') data = dropTarget(m.x - scrollX, m.y - scrollY, Array.isArray(m.exclude) ? m.exclude : []);
    else if (m.dc === 'editText') data = editText(find(m.selector), m.selector);
    else if (m.dc === 'format') data = formatText(m.cmd, m.value);
    else if (m.dc === 'links') data = Array.prototype.map.call(document.querySelectorAll('[data-link]'), (el) => {
      const l = linkOf(el);
      return { selector: selectorOf(el), rect: rectOf(el), to: l.to, transition: l.transition, trigger: l.trigger, delay: l.delay, overlay: l.overlay };
    }).filter((l) => l.rect.width > 0 || l.rect.height > 0);
    else if (m.dc === 'pins') data = pins(Array.isArray(m.items) ? m.items : []);
    else if (m.dc === 'rects') data = (Array.isArray(m.selectors) ? m.selectors : []).map((sel) => { const el = find(sel); return el ? rectOf(el) : null; });
    else if (m.dc === 'layout') data = smartLayout();
    else if (m.dc === 'smart') { smartPlay(m.from || {}, Number(m.duration) || 300, String(m.easing || 'ease-out')); data = true; }
    else if (m.dc === 'hotspots') { document.documentElement.classList.toggle('__shifty-hot', !!m.on); data = true; }
    else if (m.dc === 'tree') data = Array.prototype.filter.call(document.body.children, (c) => selectable(c) === c).map((c) => tree(c, 0));
    else return;
    e.source.postMessage({ dc: 'reply', id: m.id, data }, '*');
  });

  // In Present mode the screen is only shown once its fonts, images and shaders are in
  // (at most 2.5 s), so nothing pops in after it appears.
  const loaded = () => {
    const urls = new Set();
    document.querySelectorAll('[style*="url("]').forEach((el) => {
      const re = /url\(\s*['"]?([^'")]+)['"]?\s*\)/g;
      let mm;
      while ((mm = re.exec(el.getAttribute('style') || ''))) urls.add(mm[1]);
    });
    const img = (src) => { const i = new Image(); i.src = src; return i.decode().catch(() => 0); };
    const imgs = Array.prototype.map.call(document.images, (i) => { i.loading = 'eager'; return i.decode().catch(() => 0); });
    const shaders = window.__shiftyShadersReady ? window.__shiftyShadersReady().catch(() => 0) : 0;
    return Promise.race([
      Promise.all([document.fonts ? document.fonts.ready : 0, shaders].concat(imgs, Array.from(urls).map(img))),
      new Promise((r) => setTimeout(r, 2500))
    ]);
  };
  // A screen Present loads ahead (warm=1) stays hidden until it is shown: its delay triggers
  // start on "show" instead of on load.
  const WARM = /[?&]warm=1(&|$)/.test(location.search);
  let delaysStarted = false;
  const startDelays = () => {
    if (delaysStarted || !window.__shiftyDelays) return;
    delaysStarted = true;
    window.__shiftyDelays();
  };
  addEventListener('message', (e) => {
    if (e.source === parent && e.data && e.data.dc === 'show') startDelays();
  });
  const ready = () => (PRESENT ? loaded() : Promise.resolve()).then(() => {
    parent.postMessage({ dc: 'ready' }, '*');
    if (!WARM) startDelays();
  });
  if (document.readyState === 'complete') ready();
  else addEventListener('load', ready);
})();
`
