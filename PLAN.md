# Shifty — Plan

An open-source, local-first alternative to Paper (paper.design): an AI design canvas.
The AI agent is NOT called through an API or MCP. Instead the app embeds a real terminal
(like VS Code's integrated terminal) in a right sidebar, where the user runs their own
CLI agent — Claude Code, Codex, Gemini CLI, aider, anything. The user's own subscription
and login are used; the app never handles keys or tokens.

## What we learned about Paper (from its MCP tool definitions, 2026-11-28)
- The document is a tree of HTML/CSS nodes. Claude "designs" by calling `write_html`
  with inline-styled HTML (flexbox, padding/gap; no margin, no grid, no tables, border-box,
  SVG icons, `layer-name` attribute for layer names).
- ~45 tools: write (write_html, update_styles batch, set_text_content, duplicate_nodes,
  move/delete/rename, create_artboard), read (get_tree_summary, get_jsx inline/tailwind,
  get_computed_styles, find_nodes by style/token/text), tokens (create/get/set_tokens as
  CSS variables), see (get_screenshot, export), meta (pages, files, comments, selection).
- Why it burns tokens: it writes "one visual item per call" (15–40 round-trips per screen),
  reads canvas state back via JSX/screenshots, and loads ~45 tool schemas + a long guide
  every session. Deterministic work (duplication, token swaps) also goes through the model.

## Architecture
```
┌──────────── Desktop app (Electron) ─────────────┐
│ Canvas (center)            │ Terminal sidebar    │
│ renders design files live  │ xterm.js ⇄ node-pty │
│                            │ claude/codex/gemini │
└────────────┬───────────────┴─────────┬───────────┘
             └──── shared project folder ┘
project/
  design/*.html          one file per artboard (source of truth)
  tokens.css             design system as CSS variables
  components/*.html      reusable components
  CLAUDE.md / AGENTS.md  auto-generated rules for the agent
  .canvas/selection.json what the user currently has selected
```

### Key ideas
1. **Embedded terminal** — xterm.js + node-pty spawning a shell in the project folder;
   agent picker auto-detects installed CLIs (`which claude codex gemini`).
2. **Files are the interface (replaces MCP)** — agents already edit files. chokidar
   watches the folder and hot-reloads the canvas; canvas edits write back to the HTML.
3. **Selection bridge** — app writes `.canvas/selection.json` (file, node id, compact
   subtree outline). Rules file tells the agent: "this" = read selection.json.
   Optional "Send to agent" button types a prompt into the PTY.
4. **Tiny `canvas` CLI on PATH instead of MCP tools**:
   `canvas screenshot <artboard>`, `canvas tree <artboard>`, `canvas lint`,
   `canvas export react <artboard>` — answered by the app's local server.
5. **Token savings** — no tool schemas in context, whole screen in one file write,
   edits as diffs, state read from small JSON, repetitive work done by code.

## Build order
1. Electron shell: canvas pane + right sidebar terminal (xterm.js + node-pty), agent picker.
2. Canvas renderer: `design/*.html` in iframes on pan/zoom surface + file-watch hot reload.
3. Project generator: CLAUDE.md/AGENTS.md rules + tokens.css.
4. Selection bridge + "Send to agent".
5. Canvas editing: select, drag, style panel, write-back to HTML.
6. `canvas` CLI: screenshot, tree, lint, export.
7. Components library + token editor UI.

Stack: Electron + React + TypeScript + Vite, xterm.js, node-pty, chokidar,
Electron `capturePage` for screenshots.

## Status
- [x] Research Paper + plan (2026-11-28)
- [x] Branding: app icon (2026-11-29) — scribbled colour-shifting chameleon (marker style).
  `build/icon.png` + `build/icon.icns` (Apple 1024 grid: 824 tile + 100 margin, transparent
  corners, soft shadow; electron-builder's default buildResources). Dev sets the dock/window
  icon from `build/icon.png`. Design sources (SVG master `build/icon.svg`, `branding/`: vector
  source, Codex prompts, explored variants, `mark.svg`) are local only, not in git. Renamed driftcanvas → Shifty everywhere
  (productName, title, rules markers `<!-- shifty:start/end -->` — legacy driftcanvas markers are
  still found and replaced on Update; userData folder moved once from `driftcanvas/`; env
  `SHIFTY_PROJECT`).
  - Mono mark for small UI spots (16–24px): one potrace'd path,
    `fill="currentColor"`, tight viewBox, in `src/renderer/assets/mark.svg`, inlined
    via `?raw` in the Home nav brand row. Colour icon (`assets/logo.png`) is kept for large
    spots only (Home welcome).
  - Wordmark font: Bricolage Grotesque ExtraBold (OFL), subset to "Shifty" only
    (`src/renderer/assets/wordmark.woff2`, 1.5 KB, `font-family: 'Shifty Wordmark'`). Any new
    wordmark text needs a re-subset with the extra letters (Google Fonts `&text=`).
- [x] Step 1 + 2 — done and verified running (2026-11-28): demo renders, tokens.css edit
  hot-reloads both artboards, agent picker detects `claude`, Claude Code runs in the sidebar.
  - Main: `src/main/index.ts` — window, `canvas://project/<path>` protocol serving the
    project folder (no-store), chokidar watch of `design/` + `tokens.css`, node-pty shell
    (login shell in project root), agent detection via `command -v` in the user's shell.
  - Renderer: pan/zoom canvas (`Canvas.tsx`), xterm sidebar (`TerminalView.tsx`),
    agent picker + Launch (`Sidebar.tsx`), resizable splitter.
  - Artboard convention: `<meta name="artboard" content="1440x900">`, `<title>` = label,
    files sorted by name and laid out left to right. Default size 1440x900.
  - Demo project: `examples/Welcome to Shifty!` (was `examples/demo`) (`npm run dev:demo`).
  - UI styled after Figma UI3 dark (Refero reference): #2c2c2c panels, #1e1e1e canvas,
    #0d99ff accent, 11px Inter, small gray frame labels.
  - Install gotcha: on this machine npm didn't run dependency install scripts, so after
    `npm install` run `node node_modules/electron/install.js` and
    `npx electron-rebuild -f -w node-pty` if Electron says "Electron uninstall".
  - Terminal font: "FiraCode Nerd Font Mono" first (powerline glyphs), Menlo fallback.
- [x] Step 3 — project generator (2026-11-28), `src/main/scaffold.ts`
  - Canvas shows a "Set up" banner when CLAUDE.md/AGENTS.md lack the rules block.
  - Creates `design/` and a neutral starter `tokens.css` only if missing; writes the rules
    into CLAUDE.md + AGENTS.md as a managed block between `<!-- shifty:start … -->` /
    `<!-- shifty:end -->` markers. User text outside the block is kept; re-running is
    a no-op, and later steps update the rules by changing `RULES_MD` (~290 words).
  - Rules tell the agent: file/artboard conventions, inline flex + tokens, one write per
    screen, don't screenshot to check, and research with the `refero-design` skill /
    Refero MCP before designing.
  - Verified: scaffold idempotency tested on a scratch folder; banner renders. The click
    on "Set up" in the UI still needs a manual check.
- Refero: `refero-design` skill installed in this repo (`.agents/skills/refero-design`,
  symlinked from `.claude/skills/`). Use it for app UI and design work.
- [x] Step 4 — selection bridge + Figma-style shell (2026-11-28)
  - Inspector script injected into every served `design/**/*.html` (`src/main/inspector.ts`,
    never written to disk) answers hit-test / query / tree requests over postMessage
    (`src/renderer/bridge.ts`). Iframes stay `pointer-events: none`.
  - Interaction (Figma way): click = select deepest element (text layers as one), Esc =
    parent (then deselect), Enter = first child, click frame label = select frame, hover
    outline, size badge. Space-drag / middle-drag / Hand (H) pans; scroll pans; pinch/⌘ zooms.
  - Left panel: Pages (subfolders of `design/`, `+` creates one) and Layers (frames →
    element tree, synced with canvas selection and hover).
  - Bottom toolbar: Move (V), Hand (H), Frame (F) with size presets (Desktop 1440×1024,
    Laptop, Tablet, iPhone 393×852, Android). Clicking with Frame creates
    `design/<page>/NN-<preset>.html`, selects it and pans to it.
  - `.canvas/selection.json` written on every selection change (file, selector, layer
    path, size, HTML snippet); removed when nothing is selected.
  - "Send selection" types `[selected: "<path>" in <file> → <selector>] ` into the terminal.
  - Rules block gained Pages + Selection sections; the banner offers "Update" when a
    project's block is older than the app's (`rulesCurrent`).
  - App icons: Hugeicons free set via `src/renderer/icons.tsx` (one place to swap).
  - Verified by driving the app over CDP (`--remoteDebuggingPort`): select, Esc/Enter,
    hover, frame tool, new page, send selection, rules update.
- [~] Step 5 — in-app editing (2026-11-28), most of it done:
  - Write-back engine `src/main/patch.ts` (parse5 source locations): style merge, attribute,
    inner HTML, remove, duplicate, frame size (`<meta name="artboard">`), title. Only the
    touched range changes. History + undo/redo in `src/main/edits.ts` (rapid edits merge;
    refuses to undo over outside/agent changes). Edit menu ⌘Z/⇧⌘Z routed to the canvas.
  - Live preview: inspector script applies styles in the frame instantly; the file write is
    debounced (250 ms) and the frame is not reloaded for our own writes.
  - Inspector (`Inspector.tsx`, Paper/Figma sections): layer name; Layout (X/Y when absolute,
    rotation, W/H with Fixed/Fit/Fill, padding per side keeping tokens); Flex (direction,
    wrap, 3×3 alignment, gap); Absolute position; Clip content; Radius; Blending (opacity,
    blend mode); Text (family, weight, size, line height, letter spacing, align, color);
    Fill; Outline; Border (width, side, color); Shadow; Inner shadow; Filters (layer /
    background blur); Selection colors. Values can bind to tokens.css variables.
    Frame selected: name, size presets, W/H.
  - Canvas: corner handles (drag = fixed size), dashed parent outline, badge with modes
    ("Fit 159 × Fill 45"), double-click text to edit inline, Delete, ⌘D duplicate.
  - UI kit, no native controls: `Select.tsx` (portal dropdown, keyboard), `controls.tsx`
    (Checkbox, Slider, ColorPicker with SV square + hue + alpha + hex). Icons never shrink.
  - Agent sidebar: logo rail (Claude, Codex, Gemini, …, Terminal) + collapsible panel with
    one terminal tab per agent (multi-PTY in main); clicking a logo runs that agent.
  - Context menu (`ContextMenu.tsx`, Paper/Figma list) on canvas + Layers rows, every item
    also a shortcut: Select layer… / children / parent / deselect, Copy (⌘C, source HTML to
    the clipboard), Copy as HTML/CSS/selector/layer path, Paste (⌘V, after selection or into
    a frame), Paste to replace (⇧⌘R), Duplicate (⌘D), Copy/Paste styles (⌥⌘C/⌥⌘V), Rename
    (⌘R), Frame selection (⌥⌘G), Add/Remove flex (⇧A), Ungroup (⇧⌘G), Bring to front /
    Send to back (] / [), Move forward/backward (⌘] / ⌘[), Show/Hide (⇧⌘H; display none,
    previous value kept in data-display), Delete. Frames: duplicate frame file, delete =
    move to Trash. Structure ops in `patch.ts` keep indentation; wrap+ungroup round-trips.
  - Free frame placement: drag a frame by its label (or from inside when selected);
    positions saved in `.canvas/layout.json`; unsaved frames auto-flow to the right.
  - Motion: panels slide (agent panel + inspector), camera eases on zoom buttons/fit/reveal,
    popovers pop from their anchor, reduced-motion respected. Agent panel stays mounted when
    collapsed so terminals keep running; the rail button is the only collapse control.
  - Home screen (`Home.tsx`, Paper-style dashboard): Home tab + open-project tab in the
    title bar (close = back to Home); left nav with search (⌘F), Recents, New project,
    Open folder; Recents grid/list of local projects with "Edited x ago", frame count and a
    live preview of the first page (served as canvas://recent-N/…, laid out from
    layout.json); right-click: Open / Show in Finder / Remove from recents. Recents live in
    userData/settings.json. The app now starts on Home (flag/env still open a project).
  - New project: save dialog → folder + rules + tokens.css + first Desktop frame → opens.
  - Empty page shows frame-size presets (Desktop, Laptop, Tablet, iPhone, Android).
  - Rename page: double-click a page or right-click → Rename (inline field; Enter saves,
    Esc cancels). Renames design/<page>/; "Page 1" moves its root frames into the new folder
    and gets one more ../ in relative links. Saved positions follow the files.
  - Delete page: right-click a page → Delete page → in-app confirm dialog (frame count +
    path) → folder (or Page 1's root frame files) moved to the Trash; saved positions
    cleaned from layout.json; lands on the first remaining page.
  - Menus size to their content and support icons (page, frame and Home card menus use
    them); no "…" on items whose submenu chevron already says there is more.
  - Drag to reorder: Layers rows (top/bottom = before/after, middle of a container =
    inside) and on the canvas (drag the selected element; flex children reorder with a
    blue insertion line, absolute ones move). Engine: `moveElementTo` / `insertAt` in
    patch.ts (any parent, keeps indentation, returns the new selector).
  - Insert tools: Rectangle (R), Text (T, starts editing), Image (toolbar / ⇧⌘K, drop
    files from Finder, paste images). Images are copied into assets/ and inserted as <img>
    with a relative src. Placement: inside the container under the pointer at the pointer's
    position, else next to the element (`placement.ts`).
  - Ask bar: "Ask" pill on the selection ("/" opens it). Sends "[selected: …] request" to
    the agent tab in use, or starts the first installed agent (Claude first) with the
    request as its first prompt (shell-quoted argument).
  - Design tab (2026-11-28): Canvas | Design switch at the top of the stage.
    Design = Brief (DESIGN.md, safe Markdown preview + autosave editor), Theme (tokens.css
    list grouped by kind with light/dark values, add/edit/rename/delete — rename updates
    var() uses — plus a visual board), References (references/ images + references.json
    links and notes; drop/paste/pick). Right panel has Design | Theme tabs; Light/Dark
    also previews frames via data-theme. Rules block + scaffold mention DESIGN.md and
    references/. Engine: src/main/design.ts. Verified: token engine + reference unit tests;
    in the app: Theme tab (dark preview flips frames), DESIGN.md create/preview, token
    edit from the list, reference image/link/note. Layers panel hides in Design mode.
  - Left sidebar (Paper-style): project name + collapse button, Design | Theme tabs
    (Design = collapsible Pages + Layers; Theme = token list, larger rows). The whole
    sidebar collapses to a slim strip. Right panel = inspector only.
  - Same left sidebar in Design mode (Brief / Theme / References list) and the Canvas |
    Design switch is window-centred: no layout shift. Right panel slides in on selection.
    Thin subtle scrollbars.
  - Agent activity: while an agent edits a frame, the frame gets a soft blur + dim overlay
    with an animated logo in the Thinking Logos "solving" style (engine adapted from the
    playground's generated code, src/renderer/logo/: a dotted cube solves, then assembles
    into the mark). Claude uses the playground's baked points; Codex/Gemini are baked from
    their Hugeicons mark at runtime. The frame goes dark with only the logo on top;
    constant size, click-through. Ask pill anchors top-right and drops below if it would
    cover the frame title. Main tags each file change as app or external write (IPC wrapper window);
    external writes to design/*.html mark the frame for the agent whose terminal printed
    most recently; an Ask marks the frame while that agent stays busy (agentActivity.ts).
  - Agent efficiency: the always-loaded rules block (CLAUDE.md / AGENTS.md) is ~140 words of
    working rules (no screenshots/servers/re-reads, selection.json for "this", targeted
    edits, tokens, short replies). Conventions, template, pages/assets/references and
    efficiency tips live in .canvas/agent-guide.md, read only before a first new screen.
    The app writes both; Update appears when either is out of date.
  - Frame titles truncate to the frame's on-screen width ("…") and hide on tiny frames, so
    they never overlap when zoomed out.
  - Canvas editing round 2 (2026-12-04, issues #11 #12 #17 #18):
    - Multi-select: Shift-click (canvas + Layers), drag-select box (inside a frame selects the
      layers it touches, entering a single container that holds the box; on the empty canvas
      selects frames), ⌘A (siblings / all frames). The last picked item is the primary
      (inspector); style edits, delete, duplicate, copy, hide, lock apply to all. Dragging moves
      absolute layers together or reorders flow siblings as a block; several frames move
      together. Arrow keys nudge absolute layers (⇧ ×10). `.canvas/selection.json` holds
      `{ count, items }` when several are selected.
    - Align / distribute (inspector) for absolute layers: to the group bounds, or inside the
      parent for one layer.
    - Smart guides (`snapping.ts`): moving/resizing layers and frames snaps to sibling / frame
      edges and centres, layout-grid columns and ruler guides (6 screen px; hold ⌘ to skip),
      red guide lines. ⌥-hover shows distances to the hovered layer (or the parent).
    - Rulers + guides (⇧R or the ruler button, bottom right): drag from a ruler to add a guide,
      drag it back to delete; saved per page in `.canvas/guides.json`.
    - Layout grids per frame: `<meta name="layout-grid" content="columns: 12; gutter: 24;
      margin: 80; rows: 0; row-gutter: 0">` (inspector "Layout grid" section, `meta` EditOp);
      drawn over the frame, toggled with ⌃G (Ctrl+Shift+4 off macOS) or the grid button.
    - Lock: `data-locked="true"`; locked layers (and their contents) are skipped by canvas hit
      tests and the selection box, can't be dragged or resized, still selectable in Layers
      (lock icon on hover), right-click and ⇧⌘L. Rules tell the agent to leave them alone.
    - Per-corner radius: corner toggle in Radius writes `border-*-radius` longhands (tokens kept
      per corner); equal corners collapse back to `border-radius`.
    - Main serialises edit:apply / undo / redo so overlapping edits can't race on a file.
  - Remaining for step 5: drawing a rectangle by dragging, selection-colors editing.
- [x] Packaging + open-source setup (2026-11-29)
  - electron-builder (`electron-builder.yml`): mac DMG + zip for arm64 and x64, Windows NSIS
    x64 + arm64, Linux AppImage + deb x64 + arm64. node-pty is asarUnpacked. Mac builds are
    ad-hoc signed (`identity: "-"`), not notarised: no Apple Developer account, so testers
    right-click → Open. Local: `npm run dist:mac` (both arches cross-build on Apple silicon;
    verified both launch, detect agents and run the pty, x64 via Rosetta).
  - Windows terminal: PowerShell; agents found with `where.exe`, launched with
    `-NoExit -Command`. Linux default shell is bash when $SHELL is unset. Untested on real
    Windows/Linux machines yet.
  - CI: `.github/workflows/ci.yml` (typecheck + electron-vite build on mac/win/linux) and
    `release.yml` (tag `v*` matching package.json version → builds every platform on native
    runners → draft GitHub Release; manual run = build artifacts only).
  - Repo is public (github.com/konpeeyush/shifty). Commits use the GitHub noreply email.
    LICENSE (MIT), README, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY (private vulnerability
    reporting enabled), issue forms, PR template, Dependabot for Actions.
  - v1.0.0 published 2026-11-29 (all 10 installers). Dependabot Actions bumps merged (v7).
  - v1.1.0 (auto-update, Star button) and v1.1.1 (Star button on the right, mac full-screen
    title-bar fix) published 2026-11-29.
- [x] Auto-update (2026-11-29), `src/main/updater.ts` + `src/renderer/UpdateNotice.tsx`
  - electron-updater, GitHub provider (reads latest*.yml of the newest published release).
    Checks 10 s after start and every 4 h; packaged builds only.
  - Windows (NSIS) + Linux (AppImage/deb): downloads in the background, then a bottom-right
    card "Shifty X is ready · Restart"; also installs on quit.
  - macOS (from 1.1.2): own updater in `src/main/macUpdater.ts`, because Squirrel.Mac only
    installs into Developer-ID-signed apps and ours are ad-hoc signed. electron-updater still does
    the check; we download the arch's .zip from latest-mac.yml, verify sha512, `ditto` unzip to
    a temp folder, check its version + `codesign --verify`, then a detached sh script waits for
    the app to exit, swaps the bundle (rollback on failure) and reopens it for Restart; also
    installs on quit. Falls back to "available · Download" (release page) when the bundle can't
    be replaced (DMG, App Translocation, no write access) or the download fails. Verified both
    paths with a packaged 1.1.0 test build updating to the published 1.1.1. With a Developer ID
    later, this could go back to plain electron-updater.
  - `SHIFTY_USER_DATA=<dir>` gives a run its own data folder (test builds next to a real install).
  - "Check for Updates…" in the app menu (mac) / Help menu (win/linux) shows checking,
    progress, up-to-date or error in the same card.
  - Verified on mac with a 0.9.0 build against the published 1.0.0. Windows/Linux install
    path not yet tested on real machines (first chance: the next release).
  - Releasing: bump version, tag `v*`, publish the draft. Drafts are invisible to the updater.
- [x] "Star on GitHub" button (2026-11-29, label "Star on GitHub" since 1.1.2): right end of the title bar (moved from the left,
  next to the traffic lights, on 2026-11-29). Opens the repo in the browser; shows the live star count
  (main fetches api.github.com once per launch, `github:stars`), hidden while it is 0 or offline.
- [x] Full screen (macOS, 2026-11-29): main sends `window:fullscreen` on enter/leave; the app root
  gets `.fullscreen` and the title bar drops the 84px traffic-light inset.
- [x] Demo project rebuilt as Shifty's own landing page (2026-11-29), `examples/Welcome to Shifty!` (renamed from `demo` so it opens as "Welcome to Shifty!"): layout
  modelled on the Applio Framer template (sky hero, glass nav, pill tags, bento cards, FAQ, CTA).
  Desktop 1440 + mobile 393 frames; real app screenshots (`assets/app-*.jpg`, captured from a
  scratch copy of this project, so the page shows itself), Codex-generated sky images,
  coloured agent logos (`assets/agents/`, exported from the app's Hugeicons + Antigravity svg),
  Instrument Serif + Inter bundled in `assets/fonts/` via @font-face in tokens.css.

- [x] Export (2026-12-04, issues #6 #7), `src/main/export.ts` + `src/main/jsx.ts`
  - Inspector "Export" section (frame or layer: format, 1×/2×/3× for images, Export, "Export all
    frames on this page"), right-click "Export…" (⇧⌘E). Last format/scale per project in
    `.canvas/export.json`; files default to `<project>/exports/`.
  - Renders in a hidden window at the frame's own size (never the canvas zoom): PNG/JPG by
    capturePage with zoomFactor = scale (offscreen rendering), PDF by printToPDF in a regular
    hidden window (one page, frame/layer size; a layer is pinned top-left with everything else
    hidden). Waits for fonts, images and CSS background images first.
  - HTML: one file; tokens.css (and any stylesheet), fonts and images inlined as data URIs.
    SVG: that HTML re-serialised as XHTML in a <foreignObject> (well-formed XML).
  - Copy as React / React + Tailwind (context menu "Copy as" + inspector): parse5 → JSX (style
    objects or Tailwind classes, arbitrary values / `[prop:value]` for the rest), CSS variables
    kept, app attributes dropped, component named from the layer. "Ask <agent> to make a
    component" hands harder cases to the agent. Verified: both demo frames convert to JSX that
    compiles and server-renders with no React warnings; every format exported from the demo.

- [x] Assets (2026-12-04, issues #4 #5 #13 #16)
  - Paste SVG / Figma "Copy as SVG" (`svgImport.ts`): measured off screen; rect/circle/ellipse/
    text/image → absolutely positioned layers with inline styles, groups → named containers
    (Figma ids → layer names), paths, gradients and rotated shapes → small inline SVGs with their
    transform and inherited paint baked in. A single top-level group becomes the root layer.
  - Shader fills: drawn by the Shaders engine (github.com/shader-effects-inc/shaders, MIT, WebGPU,
    devDependency `shaders`). `src/runtime/shaders.ts` is bundled by a Vite plugin in
    electron.vite.config.ts into one script (`virtual:shifty-shaders-runtime`, ~2.9 MB) that the app
    writes to `assets/shifty-shaders.js` (refreshed when a project opens; served from the app if
    missing). Markup: `<canvas data-shader="<preset>" data-colors="…" data-speed="1">` as the layer's
    first child (layer gets position: relative; isolation: isolate) + `<script defer>` in the head.
    Telemetry is always off. Reduced motion / speed 0 = still; no WebGPU = CSS gradient fallback.
  - 14 presets in `src/shared/shaderPresets.ts`, adapted (own names, palettes, seeds, speeds; mouse
    drivers pinned, extra colors mapped to the nearest palette slot) from compositions in the
    shaders-guide preset library (github.com/codepeeyush/shaders-guide, cloned to ~/Github). The
    one-off generator lives outside the repo. Exports wait for every shader's first frame and
    use a regular hidden window when a frame has shaders (offscreen capture misses WebGPU).
  - `canvas` CLI (`src/main/cli.ts`): local server (127.0.0.1, random port + token) and a
    `canvas` script in userData/bin, put first on PATH in Shifty terminals (SHIFTY_URL/TOKEN).
    `canvas icon <name> [--size --stroke --color --set]`, `canvas icons <words>`, `canvas sets`.
  - Icons (`src/main/icons.ts`): Assets tab (left sidebar) with search, size, stroke; click to
    insert into the selection, drag onto the canvas. Project icon set in `.canvas/project.json`.
    Sets: Hugeicons and Lucide (devDependency `lucide`); the set picker shows in the Assets tab.
  - Font picker (`FontPicker.tsx`, `src/main/fonts.ts`): Project (font tokens, @font-face),
    Recent, On this computer (Local Font Access API), Google Fonts (catalogue cached a week,
    previews as tiny subsets). Picking a Google Font downloads its Latin woff2 files to
    `assets/fonts/`, adds @font-face + a `--font-<name>` token to tokens.css, sets the layer to it.
  - Rules: icons via `canvas icon`, only the project's fonts; guide documents shader presets.
  - Export: a layer that sticks out of its frame now exports (window grows to fit).

- [x] Project tools (2026-12-05, issues #8 #9 #10 #14 #15 #24), branch feat/project-tools
  - Components (`src/main/components.ts`): a main is `components/<name>.html` (own artboard
    meta); an instance is `<div data-component="<name>">` with placement styles only. The app
    expands instances from the main when either changes (empty placeholders get filled), keeping
    placement props, root attributes and `data-override` tokens (`text`, `style:<prop>`,
    `attr:<name>`) plus the old attribute order, so a no-op sync writes nothing. Editing a main
    in the app updates every instance as one undo entry across files. "Components" page in
    Pages; inspector "Component" (Go to main, Reset, Detach) / "Main component" (used N times)
    sections; Assets lists components (click inserts, drag places, double-click edits the main).
  - Prototype (#9, #24): `data-link` (project path, `back`, `close`, URL) plus optional
    `data-trigger` (click, hover, press, delay + `data-delay`), `data-open="overlay"` +
    `data-position` (center, bottom, top, left, right), `data-transition` (instant, dissolve, push,
    move-in, smart; old `slide` = push), `data-direction`, `data-duration`, `data-easing` (incl.
    spring), `data-fixed` (top/bottom, stays put while a tall frame scrolls) and
    `<meta name="flow-start" content="…">` (named flows). Parsed by `interactionOf` (shared/types)
    and its copy in the inspector script. Inspector "Prototype" section edits all of it; the frame
    inspector sets the flow start. Canvas arrows (⇧P): dashed for overlays, a chip for non-click
    triggers, stubs for Back / Close / URL; with arrows on, a handle beside the selected layer drags
    onto a frame to link it. Component instances keep these attributes.
  - Present (`Present.tsx`, ⌥⌘↵; starts on the selection, else the first flow start): fixed bar
    (Back to canvas, back, name, pager on the right, flows, layouts, hotspots, Fit/100%, restart,
    full screen). Only the layouts the page has frames for (by width), switching shows the same
    screen's frame. Phones/tablets in a device body that stays still while screens animate inside
    it; desktop uses the window as the screen. A screen is revealed once its fonts, images and
    shaders are in (max 2.5 s); delay triggers start then. Smart Animate (inspector script
    `layout` / `smart`): FLIP of layers matched by unique layer-name (roots always match),
    unmatched ones fade in. Overlays with backdrop in the visible region; Esc closes an overlay,
    then full screen, then Present; Backspace back (also when focus is inside a frame, forwarded
    as `{ dc: 'key' }`). Hotspots toggle outlines everything clickable; clicks elsewhere flash them.
    Reduced motion turns animations into short dissolves.
  - Comments (`src/main/comments.ts`, `Comments.tsx`): pins in `.canvas/comments.json` (file,
    selector, layer path, offset), re-found when the layer moves; comment tool in the toolbar,
    Comments panel grouped by frame. "Send to <agent>" (one or all open) types a numbered task
    with file, selector and path into the agent's terminal and sets `sentAt`.
  - Version history (`src/main/history.ts`, `HistoryPanel.tsx`): content-addressed snapshots in
    `.canvas/history/` (never in git) when a project opens, ~4 s after an agent stops writing,
    before an Ask, every few minutes of app edits, manual (named), and before a restore. List by
    day with "what changed", "differs from now", preview (`canvas://history-<id>/…`, this
    version vs now), restore one frame or the whole project.
  - Templates (`templates/`, `src/main/templates.ts`, `NewProjectDialog.tsx`): redesigned after
    Refero research, with Codex-generated photos, bundled OFL fonts and shader fills: Landing page
    ("Aube" sunrise clock, light-rays), Mobile app ("Kaamos" Arctic cabins, aurora; the prototyping
    showcase: timed splash with Smart Animate, card → detail Smart Animate, dates bottom sheet,
    scrolling Explore with a fixed tab bar, flow "Book a cabin"), Dashboard ("Turndown" hotel ops,
    waves), Portfolio ("Terral" architecture studio, light-rays). Binary assets are bundled with
    `?inline`; shader templates get `assets/shifty-shaders.js` installed. Each has tokens,
    DESIGN.md, components and linked frames.
    New project shows live previews (`canvas://template-<id>/…`), then a save dialog; the files
    are copied without template.json.
  - Rules/guide: components first (`ls components/`), all prototype attributes, review comments.
  - Fixed while testing: agent snapshots labelled "Your edits", page switch kept the old zoom,
    wrapped hints, bottom controls overlapping the toolbar on a narrow canvas, comment popover
    clipped, link arrows lost after a reload (stale request), template frame heights, Present felt
    like a trap (no way back), misaligned traffic lights, pager shifting with the title, screens
    popping in before their fonts/images, keys not working after clicking inside a screen.
  - Follow-ups for #24: several interactions per layer, drag/swipe and key triggers, swap overlay,
    scroll-to, interactive component states, custom easing curve, comments while presenting,
    recording a walkthrough.
  - Known, not changed: the Canvas/Design switch is centred on the window and covers the right
    panel's first row when the agent sidebar is open; all toasts use the error style.

- [x] Prototype Preview (2026-12-05, follow-up to #24), PR #26 (merged)
  - Inspector Preview (`PrototypePreview.tsx`): a small player in the Prototype section (navigate
    and overlay actions) plays the selected layer's interaction from its frame to the destination,
    with a tap on the layer first. Replays (120 ms after the last change) when animation, direction,
    easing, duration or overlay position change; click to play again; "Preview" toggle remembered
    (`shifty.protoPreview`). Frames load with `?present=1` (same frame script, waits for fonts/
    images/shaders), reload when another layer or destination is picked; replies use string ids
    so they can't be taken for Present's or the canvas's numeric ones.
  - `motion.ts`: Present's animation code (specs, easing curves, pane and overlay styles, overlay
    placement, devices) shared by Present and the Preview.
  - Fixed: a pushed-away screen used its own arrival timing (from the first screen it vanished at
    once); it now leaves with the incoming screen's timing.
  - Inspector fixes from testing: W/H get a full row with Fixed / Fit / Fill on their own row; the
    token button floats over a number field on hover (hidden while typing) instead of taking its
    room; the token list is a portal kept inside the window (was clipped by the inspector) and
    only offers size-like tokens in number fields; Select menus are moved and sized to stay inside
    the window (`fitPopover`).

- [x] Release 1.2.0 (2026-12-05): PRs #21 #22 #23 #25 #26 merged into main (fast-forward, so the
  commits keep their SHAs); CHANGELOG.md added (1.0.0 → 1.2.0). Tag v1.2.0 runs the Release workflow
  (draft release); then add the release notes and publish. Open: #19 (signing, skipped for now) and
  the #24 follow-up issue (drafted, not created yet).
- [x] What's new, support modal, app menu (2026-12-06, PR #27, merged)
  - What's new (`src/renderer/WhatsNew.tsx`): title-bar button + modal built
    from CHANGELOG.md (`?raw`, split on `## `); opens once per new top changelog version
    (localStorage `shifty.whatsNewSeen`). Hero art `assets/whats-new.jpg` (generated with Codex).
  - Support modal (`src/renderer/SupportDialog.tsx`): every launch, after What's new if both;
    Star on GitHub + Buy Me a Coffee in BMC brand style (#FFDD00, `assets/bmc-cup.svg` from Simple
    Icons, Cookie font `assets/cookie.woff2`). Links in `src/shared/links.ts`
    (BMC page: buymeacoffee.com/konpeeyush).
  - Collapsed left sidebar: floating pill (logo + show button) on the stage instead of the rail.
  - App menu (`src/main/menu.ts`): File, Edit, View (toggles with checkmarks), Tools (radio),
    Object (incl. Align), Help. Items send `menu:command`; App's `runMenu` runs the same code as
    the shortcut (Canvas gets zoom/rulers/grids via `shifty:canvas-command`). Renderer reports
    `menu:state` (checks + enabled). Shortcuts the renderer handles use `registerAccelerator:
    false` (Win/Linux); on macOS a menu command within 250ms of a handled key is dropped.
    Verified via System Events: menus, click → toggle, ⇧R/⇧P toggle exactly once.
  - Present loads ahead (Present.tsx): after a screen is shown, the screens it links to (not
    overlays) and the Back target load as hidden "warm" layers (max 4, src `&warm=1`), parked
    out of view so they don't draw (shaders included) until shown. Navigating to one reuses it in
    place; layers stack by `z` + z-index (DOM order never changes, so iframes never reload). Warm
    frames start delay triggers on `{dc:'show'}` (inspector.ts). Measured on the mobile-app
    template: a fresh screen took 2.9–3.9 s to be ready; a pre-loaded one starts its transition
    within 100 ms. Present bar: no previous-screen button (Backspace still goes back).
  - Node ids (`src/main/nodes.ts`): `data-node="n7k2"` is added to a layer only when it is handed
    to the agent (Ask bar, Send comments, Copy → Node ID); not an undo step (`edits.quietEdit`
    keeps the newest undo/redo entries in step). Chat reference: `[selected: "<path>" · node n7k2
    in <file>; \`canvas node <id>\` for details]`; selection.json has `node` when present.
    `canvas node <id> [--html|--css]` prints file, layer path, current selector, tokens used (with
    values), inline CSS, HTML. Duplicate/paste/insert drop the id (`patch.stripNodeIds`), as do
    Copy HTML, Copy as React and HTML export. Agent rules mention it. Known gap: undoing the
    edit before the id was added also removes the id.
  - ⌘C on layers copies node references (`[layer "<path>" · node n7k2 in <file>]`, one per line)
    so pasting into the agent's terminal hands over the layer, not raw HTML. ⌘V on the canvas
    resolves them (own copy from memory; otherwise `nodes:html` looks the ids up, so a bare id
    from Copy as → Node ID pastes too); anything else pastes as before. Copy as → HTML keeps raw HTML.
  - Agent panel redesign (Refero research; Superset "terminals with stage lighting" as lead):
    several sessions per agent (tabs keyed per session, "Claude Code 2"), "+" menu to open any
    agent or a terminal, middle-click closes, rail right-click = new session / close all.
    Flat mono tabs; the open one joins the terminal and is lit in its agent's colour. No right
    rail: the panel header has a hide button (like the left sidebar); collapsed, a floating pill
    at the canvas's top-right (mirrors .left-float) shows the agents (idle grey, running in
    colour with a dot or count badge) and a show-panel button. Ask pill names the agent it goes to (agents.tsx `useAgentTarget`: the open
    agent tab, else the last one, else the default) with its mark and a `/` key hint.
- [x] Release 1.3.0 (2026-12-06, published): PR #27 merged into main (fast-forward). CHANGELOG 1.3.0 entry
  (also what the What's new modal shows). Tag v1.3.0 runs the Release workflow (draft release);
  then add the release notes and publish.

## App spec — Figma-style editor (Refero research, 2026-11-28)
References: Figma UI3 file view (left Pages + Layers, bottom floating toolbar, right
Design/Prototype inspector with Position, Layout, Appearance, Fill, Stroke, Effects,
Export), Pixso/Rive editors, Rive "create artboard" flow (pick size → appears in tree and
canvas), Excalidraw export dialog (preview + format/scale/background options).

### Concept mapping (everything stays files)
| Figma | Shifty |
|---|---|
| File | project folder |
| Page | `design/<page>/` (files directly in `design/` = "Page 1") |
| Frame / artboard | one `.html` file; size in `<meta name="artboard">`, name in `<title>` |
| Layer | element; name = `layer-name` attr, else text / tag |
| Auto layout | flexbox inline styles |
| Variables / styles | `tokens.css` CSS variables (modes later via `[data-theme]`) |
| Components | `components/*.html` (step 7) |
| Comments, layout positions, history | `.canvas/*.json` (app state, not design source) |

### Layout
Title bar · left panel (Pages / Layers, later Assets tab) · canvas with bottom toolbar and
zoom controls · Inspector (step 5, docked between canvas and terminal, shown on
selection, collapsible) · agent terminal sidebar.

### Step 5 — in-app editing (writes back to the HTML, deterministic, no AI)
- Write-back engine in main: locate element by selector in the source file and patch its
  `style` / attributes / text while preserving the rest of the file's formatting.
- Inspector (Design tab): frame size + presets; position/size; auto layout (direction,
  gap, padding, align, wrap); appearance (opacity, radius); fill; stroke; effects (shadow,
  blur); typography (family, size, weight, line-height, letter-spacing, align). Every value
  can be bound to a token (`var(--…)`) from tokens.css.
- Text editing: double-click a text layer → contenteditable in the frame → write back.
- Layer ops: rename, delete, duplicate (⌘D), wrap in frame (⌥⌘G), hide, reorder by
  dragging in the Layers panel; copy/paste between frames.
- Frame ops: rename, resize with handles, duplicate, delete, reorder; page rename / delete /
  reorder. Free frame placement via `.canvas/layout.json` (today: auto left-to-right).
- Insert tools: Rectangle (R), Text (T), Image (drop/paste → `assets/`), nested frame.
- Multi-select (Shift-click), marquee drag on empty canvas.
- Undo/redo (⌘Z / ⇧⌘Z) for in-app edits: file snapshots in memory, also catches agent edits
  as history entries.

### Step 6 — export + `canvas` CLI
- Export section in the inspector + right-click "Export…": selected frame or element →
  PNG / JPG (1×, 2×, 3×), PDF (`printToPDF`), SVG (foreignObject), standalone HTML (tokens
  inlined), React/JSX (+ Tailwind option). Rendered in an offscreen window at frame size.
- `canvas` CLI for the agent: `screenshot`, `tree`, `lint`, `export`, and
  `icon <name>` (prints a Hugeicons SVG so the agent never hand-draws icons).

### Step 7 — components + tokens UI
- Assets tab: components from `components/*.html`, insert as instance, edit main.
- Variables panel (Figma "Local variables"): edit tokens.css as a table — colors, numbers,
  type; light/dark modes.

### Later
- Prototype: link frames (`data-link`), Present mode (click-through, full screen).
- Comments pinned to elements (`.canvas/comments.json`) with "send comment to agent".
- Dev mode: computed CSS, copy code, measure distances (⌥-hover), rulers, guides,
  snapping, layout grids.
- Version history (local snapshots; git only when the user asks).
- Out of scope: multiplayer, plugin store (the agent covers plugins).

## GitHub collaboration (decided 2026-12-06; phases 1, 2 and 4 released in 1.4.0)
Collaboration goes through the user's GitHub, not a Shifty server: a project can be a GitHub
repo; collaborators, history, branches and review come from GitHub. No backend, no hosting.

Decisions (with the user):
- Everyone collaborating has a GitHub account (Shifty users already run CLI agents).
- Sync is manual, like VS Code's Source Control: a panel lists what changed, "Save version"
  commits, "Sync" pulls and pushes. Diffs and conflicts are shown to the user, on the canvas.
- Comments become GitHub Issues (label `shifty-comment`, the pin's file/node/branch/commit in a
  hidden HTML comment in the body). Replies = issue comments, resolve = close. Never in the repo,
  so comments never conflict.
- Node ids on every layer, in GitHub-linked projects only, added by "Save version" just before
  the commit (local projects keep ids "on use"). 6 characters there (`n` + 5), so layers added
  on two machines don't collide. Agents' rules don't change (keep ids, don't add them).

Technical choices:
- Git engine: isomorphic-git (pure JS; no git install needed on any platform). No LFS. The
  per-layer merge is Shifty's own three-way tree merge on its primitives (readTree, writeBlob,
  writeTree, commit with two parents), not a `mergeDriver`: that gets only the file's basename
  and add/add throws MergeNotSupportedError (found 2026-12-14).
- Sign-in: GitHub OAuth device flow (code shown in the app, confirmed in the browser; needs only
  a public client id, no Shifty server). Falls back to the GitHub CLI's token (`gh auth token`)
  when it's installed and signed in. Token kept encrypted with Electron safeStorage.
- What's committed: design/, components/, tokens.css, DESIGN.md, assets/, agent rules. Not
  committed: `.canvas/` state (selection, history snapshots, comments.json) via `.gitignore`.
- Only a project whose folder is the repo root is managed; a project inside another repo shows
  that and stays local.

Build order:
1. Git + GitHub core: sign in/out, status of changed files, Save version (commit), Sync
   (fetch, merge, push), history list. Source Control panel in the left sidebar. "Publish to
   GitHub" for a local project (create the repo, push).
2. New project → "Create on GitHub" (private/public); Home → "Open from GitHub" (clone).
3. Node ids on Save version; per-layer diff ("Button › padding 12 → 16") with the changed
   layers highlighted on the canvas; node-id merge driver; conflicts resolved on the canvas
   (mine / theirs / per property).
4. Comments as GitHub Issues.
5. Branches: create/switch, compare two branches side by side on the canvas, open a PR.
6. "Publish preview" to GitHub Pages for people without Shifty (view only).

Progress:
- [x] Phase 1 core (2026-12-06, PR #30): `src/main/github.ts` (sign-in
  via device flow or the GitHub CLI's token, encrypted token, repo create/list),
  `src/main/git.ts` (status, Save version, Sync with fetch/merge/push, Publish, clone),
  Source tab in the left sidebar (`SourceControl.tsx`). Tested offline against a local git
  HTTP server: publish, clone, both-way sync, real merge, fast-forward, different-line
  auto-merge, same-line conflict left untouched, sync refused with unsaved changes. Checked
  in the app: Publish view, repo view, live change list, Save version.
- [x] Registered Shifty's GitHub OAuth app (device flow on, tokens don't expire); its client id
  `Ov23liazNvgqT3gSQTXj` is built into `GITHUB_CLIENT_ID` (2026-12-06). `SHIFTY_NO_GH_CLI=1` ignores
  the GitHub CLI's login, to try the sign-in as a new user would.
- [x] Phase 2 (2026-12-06, PR #30): New project → Save to "This computer" / "GitHub"
  (private/public; creates the repo named after the folder and pushes the first version; if
  GitHub refuses, the project stays local with a notice). Home and File menu → "Open from
  GitHub…" (your repos, newest push first, search; downloads into a folder you pick and opens
  it). An empty repo's first version goes to its default branch. The account moved to the
  bottom of a VS Code-style icon rail (sidebar 304px).
- [x] Source control polish (2026-12-06, PR #30): sidebar header shows the view's name;
  Changes and Versions are collapsible; file-type icons; click a change to see it (frames side
  by side, last saved vs now, served from `canvas://githead/`; Code tab = line diff); Discard per
  file; branch bar at the bottom with switcher, "New branch…", ahead/behind and a GitHub link.
  Sync fetches every branch. New project's "Save to GitHub" signs in inline (no note below).
- [x] Phase 4, comments as GitHub Issues (2026-12-06, PR #30): `src/main/commentsSync.ts`.
  In a GitHub-linked project a new comment becomes an issue labelled `shifty-comment` (pin in a
  hidden `<!-- shifty-comment {...} -->` in the body, a readable "On X in Y" line above it);
  Resolve/Reopen close/reopen it, editing updates it, Delete closes it as "not planned"; replies
  are issue comments. Issues are pulled on project open, after Sync and when the Comments panel
  opens (text, state, replies and collaborators' new comments follow GitHub). Offline posts are
  marked pending and retried. Existing local comments: a banner offers Share / Keep local.
  `comments.json` stays each person's local copy (git-ignored). Send to agent includes replies
  and the issue number. Tested against an in-memory GitHub (18 checks) and visually.
- [x] Tried Publish and Sync against real GitHub (user, 2026-12-06).
- [x] Review fixes (PR #30): comment sync state and running sync per project, one post per
  comment, offline edits kept as `unsent` and deletes queued in `.canvas/comments-closing.json`
  until GitHub has them, a comment is only dropped when its issue is certainly gone, issue text
  read up to Shifty's last footer separator. In-memory test now 26 checks. Also: offline at launch
  isn't taken for a sign-out, Sync's writes count as the app's own, failed clone keeps an
  existing empty folder.
- [x] Also in PR #30: Ask as a centred modal over the blurred canvas (frame preview, tall
  selections beside the prompt, frames too); Assets with collapsible sections, icon categories,
  Recent and paging; larger agent logos in the collapsed agent bar.
- [x] License: AGPL-3.0-only from 1.4.0 (PR #31); 1.3.0 and earlier stay MIT. What's new skips an
  `## Unreleased` changelog section.
- [x] Release 1.4.0 (2026-12-06, published): PRs #30 and #31 merged into main (rebase). CHANGELOG 1.4.0 entry
  (also what the What's new modal shows). Tag v1.4.0 runs the Release workflow (draft release);
  then add the release notes and publish.
- [x] Phase 3, per-layer changes and merging (issue #32, built 2026-12-14; branch `layer-merge`).
  Node ids on Save version in GitHub projects (6 characters, `n` + 5; history snapshots carry
  them). `src/main/layers.ts`: layers as the canvas sees them, matched across versions by node id,
  then by structure (tag + layer name). Changes lists each frame's changed layers ("Headline ›
  font-size 64 → 72"); a click selects the layer, an eye toggles outlines on the canvas, and the
  change view outlines them in both frames. `src/main/layerMerge.ts` + `merge.ts`: Sync merges per
  property (two people editing different layers or properties of the same layer never conflict),
  child order with diff3, delete-vs-change and move conflicts, the head as keyed lines, tokens.css
  per declaration, JSON per key path. Conflicts open a Resolve view (Yours / Theirs / Result live
  on the canvas, Mine / Theirs per property or whole, all mine / all theirs); the session is kept
  in `.canvas/merge.json` until Finish merge (a commit with both parents) or Cancel. Tests: 42 merge
  checks, 318 fuzz merges on template frames, 11 git-level checks, and in the app against a local
  git server (one real conflict resolved, merge commit pushed; a clean merge).
  Diff view reworked after review (2026-12-14): every visual diff (Changes, Compare, Resolve) is
  one full frame with a before/after slider (`DiffStage` in LayerList.tsx); the layer list (or the
  conflict cards) zooms both sides to a layer, the frames answer `{dc:'focusAsk'}` (`?measure=1`)
  so picking a layer doesn't reload them; −, +, Fit, scroll pans, pinch / ⌘-scroll zooms. Image
  files use the slider too (checkerboard). Words: Current / Incoming in Resolve, Saved / Current
  in Changes. Identical changes on alike layers fold into one line (×N, `groupChanges`). Text
  conflicts show the text without markup. The watcher now also reports `assets/`. Use cases
  tested on a copy of anpel-design with screenshots: `../shifty-review/issue-32/sheet.html`.
- [x] Phase 5, branches and pull requests (issue #32, built 2026-12-14; branch `branch-compare-pr`). Branch
  menu → Compare branches… (side by side on the canvas, per-layer list, "How they differ" or
  "What <branch> changed" since it split off). Source control shows the branch's pull request
  (state, checks, reviewers with their verdicts, comments, Open on GitHub, Compare) or offers Open
  pull request: title, target branch, description with the changed frames and layers, draft;
  pushes the branch first. Checked read-only against real GitHub data (a merged and an open PR);
  no PR was created.
- [x] Phase 6, Publish preview (issue #32, built 2026-12-14; branch `publish-preview`). `src/main/pages.ts`
  + `previewSite.ts`: the latest saved version as a view-only site on GitHub Pages, built from git
  objects (design files keep their blobs; a viewer page, `.nojekyll` and `shifty-preview.json`
  are added), committed on gh-pages via the hidden ref `refs/shifty/preview` and pushed. Then
  Pages is turned on from gh-pages. It never replaces another site: refused when Pages is
  published from another branch, folder or workflow, or gh-pages lacks the marker. Viewer: frame
  grid in canvas order, deep links `#design/x.html`, the prototype as in Present (links, back,
  close, overlays, push / move-in / dissolve, hover / press / delay, fixed layers, device-shaped
  screens). Source control → Preview card (Publish preview with a "public address" confirm,
  Update preview, Copy link, building status); comment issues and PR descriptions link to the
  frame in the preview. Remote gh-pages is hidden from the branch list. Tests: 24 checks against a
  local git server with a fake Pages API, and the site clicked through in headless Chrome. Not
  yet published to a real repository.
- [x] Release 1.5.0 (2026-12-16, published; tag v1.5.0 at f816d51). The three #32 PRs (#44 `layer-merge`, #45 `branch-compare-pr`, #46
  `publish-preview`) merged on 2026-12-14, which closed #32. Review fixes to Publish preview
  (2026-12-16): only the design files and what they load are published, a failed Pages build can be
  retried, and the viewer handles plain links, quick navigation, delay links, `mailto:` and missing
  targets. #28 is done: its last part
  merged in PR #43 (2026-12-14), which closed the issue.
  #29 (shapes) merged in PR #39.
- [ ] Editing and performance issues filed 2026-12-11 (from testing shaders in the example project):
  #33 shader fills hang the app (frames reload on every file change, live colour edits recreate
  the shader per pointer move, one WebGPU device per iframe incl. previews, full-resolution
  rendering at any zoom); #34 direct manipulation (edge handles, Shift/Alt, rotate handle,
  drag into any container / frame, arrow keys for flow layers, padding / gap / radius handles);
  #35 Layers panel (drag between frames, inline rename, eye toggle, keyboard, search);
  #36 inspector coverage (gradient / image fills, image source and fit, attributes, text
  options, min / max, constraints, tag, code view, mixed values). #34–#36 done on branch
  `editing-issues` (entries below), not yet merged.
- [~] #33 shader performance (2026-12-11): runtime (`src/runtime/shaders.ts`) updates a running shader's
  uniforms on data-colors / data-speed changes (rebuild only on preset change, changes coalesced),
  pauses on `{dc:'view'}` from the canvas (off-screen, zoom < 12 %, Home / Design / Present via
  `setFramesHidden`, View → Animated Fills via `setFramesAnimate`, while the canvas zooms / pans via
  `setFramesMoving`, still after 150 ms), on a hidden window, and after one frame when loaded with
  `?still=1` (all preview iframes) or `?preview=1`; waits up to 250 ms for the first view so it starts
  at the right pixel ratio (devicePixelRatio override in 0.25 steps; the engine samples it once per
  shader, so a zoom across a step rebuilds the shader on a twin canvas once the canvas is still; a
  rebuild mid-gesture made zooming stutter, measured on Shifty-design/launch-video). Frames no longer reload on
  file changes: `App.load` keeps the loaded version and asks the frame to `refresh` (inspector script
  fetches the file and morphs the DOM, keyed by data-node; tokens.css = stylesheet swap; falls back to a
  reload while editing text or on failure) and the frame posts `ready` after. Findings: Chromium does not
  cache `canvas://` responses (no If-None-Match), so ETag caching of the 3 MB runtime is pointless; the
  Shaders engine already shares one WebGPU device per page. Verified over CDP on a scratch copy of the
  example (same instance after 30 colour changes, disk edit / tokens edit / in-app delete patch in place,
  previews still, pause off-screen and on Home, ratio rebuild on zoom, Present). Also fixed on the way:
  Present crashed on desktop frames (`styleOf` used before its declaration). Pre-existing, not fixed:
  exporting a frame that has a shader fails with UnknownVizError (the GPU process exits; the hidden
  1440×4596 window at 1×), same on the code before this work; exports without shaders work.
- [x] #34 direct manipulation (2026-12-11, branch `editing-issues`): 8 resize handles (edge bars + corners;
  Shift keeps proportions, Alt from the centre, ⌘ no snapping; only dragged edges snap; a text layer
  gets a height only from its top / bottom edge; flex `flex`/`flex-grow` cleared on the parent's main
  axis only; frames resize from every edge, w / n edges move them), rotation grips outside the corners
  (`rotate: Ndeg`, Shift = 15°), padding / gap / radius handles on the selection (snap to space- /
  radius-named px tokens, ⌘ free; Alt on a radius = one corner; padding written as the side's
  longhand unless the layer has a `padding` shorthand), group resize scales every member, Esc cancels
  any drag (capture-phase listener). Absolute layers anchored with right / bottom keep them (inspector
  reports `anchors`). Flow layers drag into any container or frame: the inspector's `drop` message
  picks the deepest container under the pointer, except within 25 % (max 24 px) of a nested
  container's edge along its parent's flow (then beside it); `indexFromPoint` handles wrapped rows
  and the drop line sits beside the neighbour on the pointer's line; Alt copies; another frame =
  `edit:moveAcross` (one undo step over both files, links rebased). Arrows reorder a flow layer
  along its parent's axis (Shift = to the end), ⌘-arrows resize (Shift ×10). Also: the Ask pill
  keeps 24 px from a single layer's corners (rotation grips); reselect after an edit re-queries on
  every frame `ready` for 4 s (a stale ready from an earlier refresh could select the neighbour);
  a handle drag measures the live layer first (back-to-back drags lost the first one). Verified over
  CDP on a scratch copy (each handle, Esc, rotation + Shift back to 0, token snapping, drop into a
  column / across frames / Alt copy / beside a chip in a wrapped row, undo across files, arrow
  reorder, ⌘-arrows, group, frame edges, right / bottom anchors). Spacing handles reworked after
  feedback (Figma-like): nothing shows until the pointer is over the selected layer's padding (only
  sides with padding > 0, shaded, handle on the inner edge) or a gap. The gap handle needs a flex
  container (not a text layer) with a gap > 0 that `justify-content: space-*` doesn't override
  (inspector reports `layout.spread`), and two children side by side on one line (wrapped lines are
  spaced by the other gap); a drag changes only the gap along the flow (keeps "row column" values /
  the other longhand). The zone clears when the selection changes. Checked on a dedicated test screen
  (`03-test-bench.html` in the scratch project: gap / no-gap column, space-between row, wrapping row,
  one-sided padding, flex text label). Test-harness notes: CDP input acks
  stall for minutes while the window is hidden (`Page.bringToFront` + focus emulation first); menu
  accelerators (⌘Z) can't be sent over CDP, use the toolbar buttons.
- [x] #35 Layers panel (2026-12-11, branch `editing-issues`): the list is built from flattened rows
  (frames + layers) and is a focus area: ↑/↓ walk the rows (⇧ adds to the selection), ← collapses or
  goes to the parent, → expands or goes to the first child, Enter renames, Tab / ⇧Tab sibling; other
  keys (Delete, ⌘D, ⌘Z…) still reach App's handler. Double-click renames a layer (`layer-name`, empty
  removes it) or a frame (`<title>`), Esc cancels. Eye + lock on hover (always when on); ⌥-click on
  the eye solos the layer among its siblings (one undo step; `setHidden` takes a hide flag per
  target). Rows drag anywhere: multi-selection, other frames (via `moveNodes` → `moveAcross`),
  onto a frame row (its single root, else body), ⌥ copies; a closed container / frame opens after
  600 ms of hovering, the list scrolls near its edges. Search box filters by name, named text's
  content (`content` in the tree), tag or component; ↓/↑ walk the matches, Enter picks, Esc clears.
  Every frame's tree loads up front and refreshes on `ready`; selecting a layer opens its collapsed
  ancestors and scrolls its row into view; ⌥-click a chevron = all levels; Collapse all button.
  Row icons: auto-layout row / column glyph, badges for absolute, fixed / sticky, clipped, prototype
  link, shader, open comment count. `moveNodes` across files now inserts each layer right before the
  previous one (order kept for a drop "inside"), and a mixed selection's same-file layers move
  instead of being copied. Not done: reordering frames in the list (frames are listed by file name,
  so it would mean renaming files) and dragging a frame onto another page (moving the file needs
  every link, comment, layout position and flow pointing at it rewritten); Rename in the context
  menu still focuses the inspector's name field. Verified over CDP (keyboard walk, rename + Esc,
  eye, solo + undo, search by name / text, row drag reorder, multi-select into another frame,
  ⌥ copy, frame rename, row scrolled into view).
- [x] #36 inspector coverage (2026-12-11, branch `editing-issues`): Fill is a list (gradient
  linear / radial / conic with stops, angle, reverse; image with fit cover / contain / tile /
  stretch and position; then the colour) written as `background-color` + `background-image` (+ size /
  position / repeat lists), read from the authored CSS so tokens survive (`fills.ts`). Stroke (width
  per side, style, colour as longhands), a Shadows list (drop / inner), Filters (blur, brightness,
  contrast, saturate, grayscale, background blur). Layout: aspect-ratio lock, flip H / V (`scale`),
  min / max W / H; Constraints for absolute layers (left / right / both / centre `calc(50% ± Npx)` /
  scale %, z-index). Text: italic, underline, strike, case, truncate (ellipsis or N-line clamp), no
  wrap; while editing text on the canvas, B / I / U / S and colour for the selected words
  (`execCommand`, also ⌘B / ⌘I / ⌘U / ⇧⌘X). Image section for `<img>` (src + Choose…, alt, fit,
  position). Element section: tag (`retag` op; not for img / input / svg / canvas / video /
  instances), link + new tab, input type / placeholder, tooltip, aria-label, cursor, user-select.
  Code: Edit HTML (the layer's source from the file, Apply / ⌘↵ = `replace` op, one undo step).
  Several layers: fields that differ show "Mixed"; padding / radius / stroke are built per layer. A
  "+" on a colour or size field creates a token in tokens.css. Agent guide gained semantic tags,
  several fills and constraints. Fixed on the way: `retagElement` patched the end tag at a shifted
  offset (corrupted the file when the tag length changed). Verified over CDP on the test screen
  (constraints incl. read-back, flip, min / max, image fit / position / alt, link + new tab, input
  type / placeholder, cursor, retag + reselect, aspect lock / unlock, gradient keeps the colour
  token, Edit HTML + Apply + undo). Not done: gradient handles on the canvas, a link inside text
  while editing (Electron has no prompt; needs an inline field), text shadow, keeping a centre /
  scale constraint when the layer is dragged on the canvas (a drag writes px left / top).
- [x] #29 shapes (2026-12-14, branch `shapes`): drag-to-draw for every shape and text (`drawGeom` in
  Canvas: Shift square / 45° lines, Alt from the centre, a click places 100 × 100 or a 100-long line;
  preview box or line plus a size tip; Esc cancels). `src/renderer/shapes.ts` builds the markup:
  rect / ellipse / line are divs (line = 2px div turned with `rotate`), arrow / polygon / star are
  inline SVG marked `data-shape` (polygon `data-sides`, star `data-points` / `data-ratio`, corners in
  a 100 × 100 viewBox with preserveAspectRatio none). `placeTool` in App asks `dropTarget` (now
  returns `cb`, the containing block origin): absolute left/top in a container without auto layout,
  flow (flex-shrink 0, index from the point) in auto layout. Shapes never take dropped children
  (`isShape` in the inspector script). Free move: a flow layer whose parent has no auto layout
  (`parentAuto` in NodeInfo) becomes absolute on the first drag move (left/top from the parent,
  width/height kept unless fixed, a static parent gets `position: relative`); Esc restores. Toolbar
  shape menu with the last shape used; shortcuts R, O, L, ⇧L. Inspector `ShapeSection` replaces Fill
  for SVG shapes (`fill`, or `color` for an arrow) and rewrites `<polygon points>` through
  `editAttrLive(name, value, child)`; the `attr` preview now targets the exact element. New frames
  from `createArtboard` start without auto layout (`position: relative`). The user's report: a
  rectangle in "Desktop 4" couldn't be moved because that frame's root was a flex column. Verified over
  CDP on a scratch project: each shape drawn and clicked, a drawn rect dragged, a flow card in a plain
  container moved freely and Esc restored the file, a rect drawn in auto layout went into the flow,
  star points / ratio / colour written.
  Follow-ups the same day: Line tool icon (hugeicons `LineIcon` is the LINE app logo; now `LinerIcon`);
  a draw tool pressed on the bare canvas shows a notice (`onNotice`); Scale tool K (`tool === 'scale'`
  acts like Move except resize: proportions kept, an edge handle centres the other axis, no snapping,
  both axes written); Stroke row has its own grid (it shared Radius's `1fr 104px 24px`, which crushed
  the style select) with the colour first and line samples in the style menu. A press anywhere in
  the box around several selected layers (same frame) drags them all (the gap between shapes used to
  start a marquee and drop the selection). Polygon / star corners are stretched to fill the
  100 × 100 viewBox (a triangle left the bottom 25 % empty).
- [~] #28 vector editing, first part (2026-12-14, branch `shapes`, not merged): shapes inside an inline SVG
  (`isVectorPart` in the inspector script: g / path / circle / ellipse / rect / line / polyline /
  polygon / text, not inside defs / marker / clipPath…) are layers: `tree` lists them, `find` keeps them
  (the canvas hit test still picks the <svg>), NodeInfo `vectorPart` / `vectorEditable`. `{dc:'vgeom'}`
  returns the points (d / points / x1…) and the matrices (getScreenCTM + scroll, also the parent's);
  `{dc:'part'}` the shape under a point (painted first, else the smallest box). `src/renderer/vector.ts`
  parses paths (all commands, relative, several subpaths, packed arc flags) into absolute M/L/C/Q/A/Z,
  lists anchors + handles, moves / deletes points, translates, scales (`mapShape` with a page matrix
  conjugated into the shape's units) and writes the attribute back. Canvas: double-click / Enter /
  Inspector "Edit points" enters point editing (outline + points in world space, no selection box);
  dragging a shape bakes the move into its points (a translate / matrix in front of `transform` for
  circle / rect / g); its corner handles scale it; hairlines get 6 px of hit slop; previews go through
  `previewAttr` (now on the exact element), one write on release via `editAttrsAt`. Inspector: a
  shape inside an SVG gets Points, Fill, Stroke, Layer opacity; an <svg> gets `VectorPaintSection`
  (fill / stroke / width on every painted shape) with the CSS background / border as Background /
  Border, shown only when set. Merged in PR #39.
  Second part (2026-12-14, branch `vector-points`, not merged): adding points and corner / smooth.
  `vector.ts`: `nearestOnShape` (48 samples per segment mapped to the page, then a ternary search),
  `insertPoint` (L split, C / Q by de Casteljau, A by its centre form, the implied Z line written
  out, a polygon's edge), `pointType` / `togglePointType` (neighbouring segments become cubics, arcs
  in quarter turns; smooth = handles along next − prev at a third of each side; corner = handles on
  the point, then C with both handles on its ends → L), `movePoint` mirrors the other handle of a
  smooth point (within 3°, keeping its length; ⌥ breaks it), `pointsOf` hides handles on their point.
  Canvas: a ghost dot on the outline within 6 px, a press there inserts and drags the point; a
  double press on an anchor toggles it (pointer capture hides dblclick's target). Inspector:
  `PointsControl` with Corner / Smooth over `shifty:point` / `shifty:point-type` / `shifty:point-ask`.
  Pen tool (same branch): Tool 'pen' (P, toolbar button after the shapes). Canvas state `pen` (points
  in frame units with hin / hout), `penDrag`; a press adds a point (⇧ 45° from the last), a drag sets
  hout and mirrors hin, a press within 8 px of the first point closes; Enter / Esc finish, Delete
  removes the last point, switching tools finishes. `penSegs` / `pathBounds` in vector.ts; App
  `placePath` inserts `pathHtml` (shapes.ts: an svg the size of the outline's box, viewBox 0 0 w h,
  overflow visible, 2 px #1e1e1e stroke, no fill) into the drop target under the first point.
  Joining ends (same branch): `otherEnd` / `openPathKey` / `closeSubpath` in vector.ts; a dragged end
  snaps onto its subpath's other end within 8 px (`vdrag.join`, both points lit), release adds the Z
  (the ends coincide, so they show as one point). Inspector "Close path" (`shifty:close-path`); the
  Points section also shows for an <svg> whose only shape is editable.
  Pen continuing a path (same branch): pen state `cont` (shape turned with `reverseSubpath` when
  continuing from the start, its matrix, the subpath's last segment, its start); started by picking
  the pen while editing points with an open end selected (tool effect) or by a pen press within 8 px
  of an open end of the selected shape (`penTarget`, fetched while the pen is picked); a press on the
  start closes it; `appendPen` maps the pen points back through invert(m) and splices them in (a
  straight closing line is the Z). `commitShape` writes every point edit and refits a 1:1 SVG whose
  only shape is the path (unit matrix, absolute, px left / top): path moved to 0 0, viewBox / width /
  height and left / top / width / height updated. patch.ts `setAttribute` now finds attributes by
  their lowercased source name (parse5 keys `viewBox` as `viewbox`), so mixed-case SVG attributes
  are replaced instead of duplicated (main process: needs an app restart).
  Third part (2026-12-14, branch `vector-props`, not merged): SVG properties and icon controls.
  The frame script's vector paint also reports linecap / linejoin / dasharray / dashoffset and
  `gradientOf(fill)` (a `url(#id)` fill's linear / radial gradient: stops, coordinates, how many
  elements use it, its lone `<defs>` parent); an <svg> reports `svg: {viewBox, par, bbox}`.
  `VectorPaintSection`: Fill is Solid / Gradient (GradientEditor limited to linear / radial; ours
  are `sg-xxxxxx` in objectBoundingBox units, `src/renderer/svgGradient.ts`), edited in place when
  only the selected shapes use it, else a new `<defs>` is appended and the shapes get
  `fill: url(#id)`; back to Solid removes our gradient when nothing else uses it. Stroke gets
  Solid / Dashed / Dotted with Dash and Gap, cap and join. `ViewBoxSection` (X / Y / W / H,
  Fit / Fill / Stretch as preserveAspectRatio, Fit to content from getBBox). `SwapIcon` for a
  24×24 icon: search the project's icon set, keep the stroke width and colour, rename a slug-like
  layer. useEditing `applyOps` (several ops, one undo step). patch.ts `locate` compares tag names
  case-insensitively, so camel-case SVG elements (`linearGradient`, `clipPath`) are found
  (main process: needs an app restart).
  Merged in PR #41 (2026-12-14); merging it closed #28 by mistake ("doesn't close #28" in the PR
  text), reopened the same day.
  Fourth part (2026-12-14, branch `vector-ops`, not merged): `src/renderer/fit.ts` (Schneider curve
  fitting); vector.ts `pencilSegs`, `simplifyPath` (corners over 20° kept unless both sides are
  shorter than 3× the tolerance, runs refitted, straight runs become lines), `roundCorners` (straight
  corners only, at most half of each side, written as one cubic), `toPathSegs`, `transformSegs`.
  Pencil tool (toolbar Pen / Pencil group, no key: ⇧P is Prototype Links): coalesced pointer samples
  ≥ 1.5 screen px apart, fitted within 2 screen px, closed when it ends within 10 px of its start;
  keeps the tool. Frame script `{dc:'vitems'}`: per selected layer its shapes' outlines (rect / circle
  / ellipse / polygon / line as path data, drawn CSS boxes from their border radii and rotation),
  matrices, computed paint, attributes, document order. `src/renderer/vectorOps.ts`
  `writeOutline`: outline in page units → one SVG: the bottom-most shape becomes a <path> (data-shape
  attrs dropped); else a new "Vector" SVG replaces the bottom-most layer. Flatten ⌘E (menu, context
  menu), Inspector Points: Round corners (radius in page px), Simplify (1.5 screen px); a polygon or
  line becomes a path (`onReplacePath`). useEditing `applyOpsAndSelect`.
  Booleans and outline stroke (same branch, approved 2026-12-14): Skia's PathKit (`pathkit-wasm`
  1.0.0, devDependency, BSD-3). `src/renderer/pathOps.ts` (loaded on first use, its own chunk):
  `booleanSegs` (sequential ops, bottom-most first; subtract = bottom minus the rest),
  `outlineSegs` (dash first pair → stroke → simplify() → our `simplifyPath` at 0.25 px). PathKit
  results fill even-odd (simplify() sets it), written as `fill-rule: evenodd`. The wasm reaches the
  renderer as base64 through the `virtual:pathkit-wasm` plugin in electron.vite.config.ts (the
  packaged app loads from file://, where fetch can't read it; Vite 8 has no `?inline` for wasm);
  the CSP allows 'wasm-unsafe-eval'. vectorOps `booleanOps`, `outlineStrokeOps` (stroked shapes,
  widths and dashes scaled to the page, unioned; a filled shape keeps its fill: stroke none + the
  outline inserted after it). App `vectorOp` (⌥⇧U / S / I / X, ⌥⌘O, Object menu Boolean submenu,
  context menu, `shifty:vector-op` from the Inspector's Boolean section and Stroke's Outline
  stroke button).
  Last part (2026-12-14, branch `vector-io`, not merged): Canvas drop reads `.svg` files up to
  200 KB (`SVG_INLINE_MAX`) as text → App `onDropFiles(paths, svgs, …)` → `svgToLayers(text, name)`
  inline (unreadable ones fall back to `importAssets`). svgImport `tidy()`: comments and foreign-
  namespace attributes out, `inlineStyles` (CSSStyleSheet.replaceSync; rules sorted by specificity
  then order, one declaration per property, own style on top; pseudo-class / @media rules dropped,
  @font-face / @keyframes kept; classes used by inlined rules removed), `prefixIds` (`s<time><seq>-`,
  url(#…), href="#…", aria-labelledby), blank lines collapsed; a dropped file names the root layer.
  export.ts `vectorSvg`: an SVGGraphicsElement layer exports as a standalone SVG (its shapes in a
  <g> with the screen matrix, inherited paint from the page resolved, var() / currentColor
  resolved per attribute and style declaration, data-* / layer-name / class dropped, used defs
  copied, strokes padded unless the <svg> clips them, one element per line outside <text>); other
  layers keep the foreignObject export. `src/renderer/shapes.ts` moved to `src/shared/shapes.ts`;
  `shapeHtml(…, opts)` takes sides / points / ratio / radius / fill / stroke. CLI `canvas svg
  <file> [--name]` (main runs `window.__shiftySvgToLayers` in the app window via
  executeJavaScript) and `canvas shape <kind> …`; agent guide mentions both. Sidebar `vectorKind`
  adds "(star, 5 points)", "(path in an SVG)", "(vector)" to the Ask selection reference.

## Session log
- 2026-11-28 → 29: Steps 1–5 built and committed (see Status). Last commits: 517c108 agent
  rules split, 7d16ede agent activity overlay + polish, 64dc1ef plan. Uncommitted at end:
  frame-title truncation fix (Canvas.tsx, styles.css), empty states centred (styles.css).
- Next session — pick from: commit the title fix; Step 6 (export PNG/PDF/SVG/HTML/React +
  `canvas` CLI incl. `canvas icon`); multi-select + marquee; snapping/smart guides; drawing a
  rectangle by dragging; selection-colors editing; per-corner radius; lock; comments pinned to
  elements; packaging (signed app, fix npm install scripts).
- How UI work is verified here: run `npx electron-vite dev --remoteDebuggingPort 9333` on a
  scratch copy of `examples/Welcome to Shifty!` (SHIFTY_PROJECT=…), drive it over CDP (real mouse/key
  events, screenshots), check the written files, then remove the scratch project from
  recents in userData/settings.json.
- 2026-12-14: #28 finished. PR #41 (SVG properties), PR #42 (pencil, flatten, booleans, outline
  stroke, round corners, simplify, smooth frame drag, GitHub icon on Source control) and PR #43
  (SVG files dropped inline, tidy SVG import, plain SVG export of vectors, `canvas svg` /
  `canvas shape`, vector kind in Ask) are merged; main at cc489aa. The 1.5.0 release is deferred
  until #32 is done.
- 2026-12-14: #32 phases 3, 5 and 6 built and opened as three stacked PRs (branches `layer-merge`,
  `branch-compare-pr`, `publish-preview`; see Status).
  Testing setup: a local smart-HTTP git server (`git http-backend` behind a small Node server) as
  the remote, two clones as two people; TS tests run with jiti, electron swapped for a stub (fake
  token, fake Pages API) where main-process GitHub code is involved. PR and Pages checks against
  real GitHub stayed read-only.
- 2026-12-16: 1.5.0 published. The macOS release job was cancelled once (no free GitHub runner);
  `gh run rerun <id> --failed` added the Mac files to the same draft.
- Next session: still worth a real-world try: Publish preview on a public test repo, and a
  two-person Sync with a conflict. Layer merging, branch compare and pull requests haven't had a
  code review.
