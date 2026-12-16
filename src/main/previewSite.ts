/**
 * The view-only site of a published preview (GitHub Pages): one index.html next to the project's
 * own design files. It lists the frames and plays the prototype like Present does: links
 * (data-link), back, close, overlays, transitions and delay/hover/press triggers. Frames are
 * served unchanged; the viewer reaches into them (same origin) to wire the links.
 */

export interface SiteFrame {
  path: string
  name: string
  width: number
  height: number
}

export interface Site {
  name: string
  repo: string
  branch: string
  version: string
  message: string
  publishedAt: number
  frames: SiteFrame[]
  /** Sizes of other linkable files (components shown as overlays) */
  sizes: Record<string, { width: number; height: number }>
}

/** The file that marks a gh-pages branch as Shifty's (so another site there is never replaced). */
export const MARKER = 'shifty-preview.json'

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export function viewerHtml(site: Site): string {
  const data = JSON.stringify(site).replace(/</g, '\\u003c')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Shifty preview">
<meta name="robots" content="noindex">
<title>${esc(site.name)} · Preview</title>
<style>${CSS}</style>
</head>
<body>
<header class="top">
  <a class="home" href="#" title="All frames">${esc(site.name)}</a>
  <span class="crumb" id="crumb"></span>
  <span class="spacer"></span>
  <span class="nav" id="nav" hidden>
    <button id="prev" title="Previous frame (←)">‹</button>
    <span id="pos"></span>
    <button id="next" title="Next frame (→)">›</button>
    <button id="restart" title="Back to where this flow started">Restart</button>
  </span>
  <span class="meta" title="${esc(site.message)}">View only · ${esc(site.branch)} · <span id="when"></span></span>
</header>
<main id="grid" class="grid"></main>
<section id="view" class="view" hidden><div id="stage" class="stage"></div></section>
<script>const SITE = ${data};
${JS}</script>
</body>
</html>
`
}

const CSS = `
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{background:#1e1e1e;color:#f2f2f2;font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;display:flex;flex-direction:column;overflow:hidden}
.top{flex:none;display:flex;align-items:center;gap:12px;height:48px;padding:0 16px;border-bottom:1px solid #383838;background:#2c2c2c}
.home{color:#fff;font-weight:600;text-decoration:none;white-space:nowrap}
.crumb{color:#b3b3b3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.crumb:not(:empty)::before{content:"/";margin-right:12px;color:#6b6b6b}
.spacer{flex:1}
.meta{color:#8f8f8f;font-size:12px;white-space:nowrap}
.nav{display:flex;align-items:center;gap:4px;color:#b3b3b3;font-size:12px}
.nav[hidden]{display:none}
.nav button{height:26px;min-width:26px;padding:0 8px;border:1px solid #444;border-radius:6px;background:transparent;color:#f2f2f2;font:inherit;cursor:pointer}
.nav button:hover{background:#383838}
#pos{min-width:44px;text-align:center}
.grid{flex:1;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:28px 24px;padding:28px 24px 48px;align-content:start}
.grid[hidden]{display:none}
.card{display:flex;flex-direction:column;gap:8px;color:inherit;text-decoration:none}
.thumb{position:relative;overflow:hidden;border-radius:8px;background:#2c2c2c;box-shadow:0 0 0 1px #383838}
.card:hover .thumb{box-shadow:0 0 0 2px #0d99ff}
.thumb iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0;pointer-events:none;background:#fff}
.card-name{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.card-size{color:#8f8f8f;font-size:11px}
.view{flex:1;min-height:0;position:relative}
.view[hidden]{display:none}
.stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden}
.screen{position:relative;flex:none;transform-origin:center;overflow:hidden;background:#fff;box-shadow:0 12px 48px #0008}
.screen.phone{border-radius:28px}
.pane{position:absolute;inset:0;background:#fff;overflow:hidden}
.pane iframe{display:block;border:0;width:100%;height:100%}
.backdrop{position:absolute;inset:0;background:#0006;opacity:0;transition:opacity .2s}
.backdrop.on{opacity:1}
.overlay{position:absolute;overflow:hidden;box-shadow:0 12px 48px #0006;background:#fff}
.overlay iframe{display:block;border:0;width:100%;height:100%}
.hint{position:absolute;pointer-events:none;border-radius:4px;background:rgba(13,153,255,.18);box-shadow:0 0 0 2px rgba(13,153,255,.85);animation:hint .9s ease-out forwards}
@keyframes hint{0%,55%{opacity:1}100%{opacity:0}}
.toast{position:absolute;left:50%;bottom:24px;transform:translateX(-50%);padding:8px 12px;border-radius:8px;background:#000c;color:#fff;font-size:12px;pointer-events:none}
.empty{padding:48px;color:#8f8f8f}
`

// Plain JS (no template literals): it's inserted into a template literal above.
const JS = String.raw`
(function () {
  var frames = SITE.frames;
  var byPath = {};
  frames.forEach(function (f) { byPath[f.path] = f; });
  var $ = function (id) { return document.getElementById(id); };
  var EASE = { 'ease-out': 'cubic-bezier(0.22, 1, 0.36, 1)', 'ease-in-out': 'cubic-bezier(0.65, 0, 0.35, 1)', 'ease-in': 'cubic-bezier(0.55, 0, 1, 0.45)', linear: 'linear', spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)' };
  var OFFSET = { right: 'translateX(100%)', left: 'translateX(-100%)', bottom: 'translateY(100%)', top: 'translateY(-100%)' };
  var OPP = { right: 'left', left: 'right', bottom: 'top', top: 'bottom' };
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  var when = new Date(SITE.publishedAt);
  $('when').textContent = when.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  $('when').parentNode.title = 'Version ' + SITE.version + ': ' + SITE.message + '\nPublished ' + when.toLocaleString();

  // ---------- all frames ----------
  var grid = $('grid');
  if (!frames.length) grid.innerHTML = '<p class="empty">No frames in this version.</p>';
  frames.forEach(function (f) {
    var a = document.createElement('a');
    a.className = 'card';
    a.href = '#' + f.path;
    var t = document.createElement('div');
    t.className = 'thumb';
    var name = document.createElement('div');
    name.className = 'card-name';
    name.textContent = f.name;
    var size = document.createElement('div');
    size.className = 'card-size';
    size.textContent = f.width + ' × ' + f.height;
    a.appendChild(t); a.appendChild(name); a.appendChild(size);
    grid.appendChild(a);
    var shown = Math.min(f.height, Math.round(f.width * 1.25));
    var fit = function () {
      var k = t.clientWidth / f.width;
      t.style.height = Math.round(shown * k) + 'px';
      var fr = t.querySelector('iframe');
      if (fr) fr.style.transform = 'scale(' + k + ')';
    };
    var io = new IntersectionObserver(function (es) {
      if (!es[0].isIntersecting) return;
      io.disconnect();
      var fr = document.createElement('iframe');
      fr.src = f.path;
      fr.width = f.width;
      fr.height = shown;
      fr.tabIndex = -1;
      fr.setAttribute('scrolling', 'no');
      fr.title = f.name;
      t.appendChild(fr);
      fit();
    }, { rootMargin: '400px' });
    io.observe(t);
    new ResizeObserver(fit).observe(t);
  });

  // ---------- one frame, playing the prototype ----------
  var stage = $('stage');
  var screen = null;   // { el, frame, w, h }
  var panes = [];      // screens in the base layer (the top one is on show)
  var overlays = [];   // open overlays, the last one on top
  var stack = [];      // how each history entry arrived: { path, link }
  var current = -1;   // the history entry on show
  var timers = [];
  var settle = null;   // ends the running transition now: its new screen stays, the others go

  // Leaving a screen: its delay links no longer fire, and a running transition is over.
  var leave = function () {
    timers.forEach(clearTimeout);
    timers = [];
    if (settle) settle();
  };

  // A device-shaped screen per width (phone, tablet, 16:10 desktop): taller frames scroll inside it,
  // and frames of the same width share it, so links between them animate.
  var screenOf = function (f) {
    var w = f.width;
    var ratio = w < 600 ? 844 / 390 : w < 1100 ? 4 / 3 : 10 / 16;
    return { w: w, h: Math.round(w * ratio), phone: w < 600 };
  };
  var sizeOf = function (p) { return byPath[p] || SITE.sizes[p] || { width: 390, height: 844 }; };

  var fitScreen = function () {
    if (!screen) return;
    var k = Math.min(1, (stage.clientWidth - 48) / screen.w, (stage.clientHeight - 48) / screen.h);
    screen.el.style.transform = 'scale(' + Math.max(0.05, k) + ')';
  };
  new ResizeObserver(fitScreen).observe(stage);

  var linkOf = function (el) {
    var g = function (n) { return el.getAttribute(n); };
    var pick = function (v, ok, d) { return ok.indexOf(v) >= 0 ? v : d; };
    var tr = g('data-transition');
    return {
      to: g('data-link'),
      trigger: pick(g('data-trigger'), ['click', 'hover', 'press', 'delay'], 'click'),
      delay: Math.max(0, Number(g('data-delay')) || 800),
      overlay: g('data-open') === 'overlay',
      position: pick(g('data-position'), ['center', 'bottom', 'top', 'left', 'right'], 'center'),
      transition: tr === 'slide' ? 'push' : tr === 'smart' ? 'dissolve' : pick(tr, ['instant', 'dissolve', 'push', 'move-in'], 'instant'),
      direction: pick(g('data-direction'), ['right', 'left', 'bottom', 'top'], 'right'),
      duration: Math.max(0, Number(g('data-duration')) || 300),
      easing: pick(g('data-easing'), ['ease-out', 'ease-in-out', 'ease-in', 'linear', 'spring'], 'ease-out')
    };
  };
  var anim = function (el, from, to, link, done) {
    if (reduce || link.transition === 'instant' || !el.animate) { if (done) done(); return; }
    var a = el.animate([from, to], { duration: link.duration, easing: EASE[link.easing] || 'ease-out', fill: 'both' });
    a.onfinish = function () { a.cancel(); if (done) done(); };
    return a;
  };

  // Links inside a frame (same origin): like Present, with a flash of what's clickable on a miss.
  var wire = function (iframe, isOverlay) {
    var doc;
    try { doc = iframe.contentDocument; } catch (e) { return; }
    if (!doc || !doc.body) return;
    var st = doc.createElement('style');
    st.textContent = '[data-link]:not([data-trigger="delay"]){cursor:pointer}';
    doc.head.appendChild(st);
    var target = function (e) { return e.target && e.target.closest && e.target.closest('[data-link]'); };
    // Only the frame in charge acts: the top overlay, else the screen on show (not one that's leaving).
    var live = function () {
      if (isOverlay) return overlays.length > 0 && overlays[overlays.length - 1].frame === iframe;
      return !overlays.length && panes.length > 0 && panes[panes.length - 1].contains(iframe);
    };
    doc.addEventListener('click', function (e) {
      // Also for plain links and buttons: they'd take the frame away from the design.
      e.preventDefault();
      var el = target(e);
      if (!el) { if (live()) hint(doc, iframe); return; }
      var l = linkOf(el);
      if (l.trigger === 'click' && live()) go(l);
    }, true);
    doc.addEventListener('submit', function (e) { e.preventDefault(); }, true);
    doc.addEventListener('pointerdown', function (e) {
      var el = target(e);
      if (el && live() && linkOf(el).trigger === 'press') go(linkOf(el));
    }, true);
    doc.addEventListener('mouseover', function (e) {
      var el = target(e);
      if (el && live() && linkOf(el).trigger === 'hover' && !(e.relatedTarget && el.contains(e.relatedTarget))) go(linkOf(el));
    }, true);
    doc.addEventListener('keydown', function (e) { key(e); }, true);
    doc.querySelectorAll('[data-link][data-trigger="delay"]').forEach(function (el) {
      var l = linkOf(el);
      timers.push(setTimeout(function () { if (doc.defaultView && live()) go(l); }, l.delay));
    });
    fixLayers(doc);
  };
  // data-fixed layers stay put while the frame scrolls in its screen.
  var fixLayers = function (doc) {
    var win = doc.defaultView;
    var H = doc.documentElement.scrollHeight;
    if (H <= win.innerHeight + 1) return;
    doc.querySelectorAll('[data-fixed]').forEach(function (el) {
      var r = el.getBoundingClientRect();
      var cs = win.getComputedStyle(el);
      if (cs.position === 'static' || cs.position === 'relative') {
        var ph = doc.createElement('div');
        ph.style.cssText = 'flex:none;width:' + r.width + 'px;height:' + r.height + 'px;margin:' + cs.margin;
        el.parentNode.insertBefore(ph, el);
      }
      var top = el.getAttribute('data-fixed') === 'top';
      Object.assign(el.style, { position: 'fixed', left: r.left + 'px', width: r.width + 'px', right: 'auto', margin: '0', zIndex: '1000' });
      if (top) Object.assign(el.style, { top: r.top + win.scrollY + 'px', bottom: 'auto' });
      else Object.assign(el.style, { top: 'auto', bottom: Math.max(0, H - (r.bottom + win.scrollY)) + 'px' });
    });
  };
  var hint = function (doc, iframe) {
    var box = iframe.getBoundingClientRect();
    var k = box.width / iframe.clientWidth || 1;
    var host = screen.el.getBoundingClientRect();
    doc.querySelectorAll('[data-link]').forEach(function (el) {
      if (linkOf(el).trigger === 'delay') return;
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var d = document.createElement('div');
      d.className = 'hint';
      var s = host.width / screen.w;
      d.style.left = (box.left - host.left + r.left * k) / s + 'px';
      d.style.top = (box.top - host.top + r.top * k) / s + 'px';
      d.style.width = r.width * k / s + 'px';
      d.style.height = r.height * k / s + 'px';
      screen.el.appendChild(d);
      setTimeout(function () { d.remove(); }, 950);
    });
  };
  var frameEl = function (path, isOverlay) {
    var fr = document.createElement('iframe');
    fr.src = path;
    fr.title = sizeOf(path).name || path;
    fr.addEventListener('load', function () { wire(fr, isOverlay); });
    return fr;
  };

  // Shows a screen: the first one builds the device screen; later ones animate in over it.
  var show = function (path, link, back) {
    var f = sizeOf(path);
    $('crumb').textContent = f.name || path;
    document.title = (f.name || path) + ' · ' + SITE.name;
    var i = frames.findIndex(function (x) { return x.path === path; });
    $('pos').textContent = i >= 0 ? i + 1 + ' / ' + frames.length : '';
    var sc = screenOf(f);
    var pane = document.createElement('div');
    pane.className = 'pane';
    pane.appendChild(frameEl(path, false));
    closeOverlays(true);
    leave();
    if (!screen || screen.w !== sc.w || screen.h !== sc.h || !link || link.transition === 'instant') {
      stage.innerHTML = '';
      var el = document.createElement('div');
      el.className = 'screen' + (sc.phone ? ' phone' : '');
      el.style.width = sc.w + 'px';
      el.style.height = sc.h + 'px';
      el.appendChild(pane);
      stage.appendChild(el);
      screen = { el: el, w: sc.w, h: sc.h };
      panes = [pane];
      fitScreen();
      return;
    }
    var old = panes[panes.length - 1];
    var dir = back ? OPP[link.direction] : link.direction;
    screen.el.appendChild(pane);
    panes.push(pane);
    var running = [];
    var drop = function () {
      settle = null;
      running.forEach(function (a) { if (a) a.cancel(); });
      panes.forEach(function (p) { if (p !== pane) p.remove(); });
      panes = [pane];
    };
    settle = drop;
    if (link.transition === 'dissolve') { running.push(anim(pane, { opacity: 0 }, { opacity: 1 }, link, drop)); return; }
    if (back && link.transition === 'move-in') {
      // The screen that moved in moves out again, uncovering the one below.
      screen.el.insertBefore(pane, old);
      running.push(anim(old, { transform: 'none' }, { transform: OFFSET[OPP[dir]] }, link, drop));
      return;
    }
    running.push(anim(pane, { transform: OFFSET[dir] }, { transform: 'none' }, link, drop));
    if (link.transition === 'push') running.push(anim(old, { transform: 'none' }, { transform: OFFSET[OPP[dir]] }, link));
  };

  var openOverlay = function (link) {
    var f = sizeOf(link.to);
    var w = Math.min(f.width, screen.w), h = Math.min(f.height, screen.h);
    var p = link.position;
    var bd = document.createElement('div');
    bd.className = 'backdrop';
    bd.addEventListener('click', function () { closeOverlay(); });
    var box = document.createElement('div');
    box.className = 'overlay';
    box.style.width = w + 'px';
    box.style.height = h + 'px';
    box.style.left = (p === 'left' ? 0 : p === 'right' ? screen.w - w : (screen.w - w) / 2) + 'px';
    box.style.top = (p === 'center' ? (screen.h - h) / 2 : p === 'bottom' ? screen.h - h : 0) + 'px';
    var fr = frameEl(link.to, true);
    box.appendChild(fr);
    screen.el.appendChild(bd);
    screen.el.appendChild(box);
    requestAnimationFrame(function () { bd.classList.add('on'); });
    var from = link.transition === 'dissolve' ? { opacity: 0 } : p === 'center' ? { opacity: 0, transform: 'scale(0.96)' } : { transform: OFFSET[p] };
    anim(box, from, { opacity: 1, transform: 'none' }, link);
    overlays.push({ box: box, backdrop: bd, frame: fr, link: link });
  };
  var closeOverlay = function () {
    var o = overlays.pop();
    if (!o) return false;
    var p = o.link.position;
    o.backdrop.classList.remove('on');
    var to = o.link.transition === 'dissolve' ? { opacity: 0 } : p === 'center' ? { opacity: 0, transform: 'scale(0.96)' } : { transform: OFFSET[p] };
    anim(o.box, { opacity: 1, transform: 'none' }, to, o.link, function () { o.box.remove(); o.backdrop.remove(); });
    if (reduce || o.link.transition === 'instant') { o.box.remove(); o.backdrop.remove(); }
    return true;
  };
  var closeOverlays = function (now) {
    while (overlays.length) {
      var o = overlays.pop();
      if (now) { o.box.remove(); o.backdrop.remove(); }
    }
  };

  var say = function (text) {
    var d = document.createElement('div');
    d.className = 'toast';
    d.setAttribute('role', 'status');
    d.textContent = text;
    $('view').appendChild(d);
    setTimeout(function () { d.remove(); }, 2500);
  };

  var go = function (link) {
    var to = link.to;
    if (to === 'close') return closeOverlay();
    if (to === 'back') return overlays.length ? closeOverlay() : history.back();
    if (/^https?:\/\//i.test(to)) return window.open(to, '_blank', 'noopener');
    if (/^mailto:/i.test(to)) { location.href = to; return; }
    to = to.replace(/^\.?\//, '');
    if (!byPath[to] && !SITE.sizes[to]) return say('Link target not found: ' + to);
    if (link.overlay) return openOverlay(Object.assign({}, link, { to: to }));
    stack = stack.slice(0, (history.state && history.state.i) + 1 || 1);
    stack.push({ path: to, link: link });
    history.pushState({ i: stack.length - 1 }, '', '#' + to);
    current = stack.length - 1;
    show(to, link, false);
  };

  // ---------- routing: #design/x.html opens a frame, # lists them ----------
  var route = function (e) {
    var path = decodeURIComponent(location.hash.slice(1));
    var f = path && sizeOf(path);
    if (!path || !f || (!byPath[path] && !SITE.sizes[path])) {
      $('grid').hidden = false;
      $('view').hidden = true;
      $('nav').hidden = true;
      $('crumb').textContent = '';
      document.title = SITE.name + ' · Preview';
      closeOverlays(true);
      leave();
      stage.innerHTML = '';
      panes = [];
      screen = null;
      stack = [];
      current = -1;
      return;
    }
    $('grid').hidden = true;
    $('view').hidden = false;
    $('nav').hidden = false;
    var i = e && e.state ? e.state.i : -1;
    // Back or forward through the prototype: replay the link's animation (reversed going back).
    if (i >= 0 && stack[i] && stack[i].path === path && screen) {
      var back = i < current;
      var leaving = back ? stack[current] : stack[i];
      show(path, leaving && leaving.link, back);
    } else {
      stack = [{ path: path, link: null }];
      history.replaceState({ i: 0 }, '', '#' + path);
      show(path, null, false);
      i = 0;
    }
    current = i;
  };
  window.addEventListener('popstate', route);
  route();

  var step = function (d) {
    var path = decodeURIComponent(location.hash.slice(1));
    var i = frames.findIndex(function (x) { return x.path === path; });
    var next = frames[(i + d + frames.length) % frames.length];
    if (next) location.hash = next.path;
  };
  var key = function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var t = e.target;
    if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
    if ($('view').hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); if (!closeOverlay()) location.hash = ''; }
    else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'Backspace') { e.preventDefault(); if (!closeOverlay()) history.back(); }
  };
  document.addEventListener('keydown', key);
  $('prev').onclick = function () { step(-1); };
  $('next').onclick = function () { step(1); };
  $('restart').onclick = function () { var first = stack[0]; if (first) location.hash = first.path; };
})();
`
