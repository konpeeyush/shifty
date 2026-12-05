# Changelog

What changed in each version of Shifty. Downloads and upgrade notes are on the
[Releases](https://github.com/konpeeyush/shifty/releases) page.

## 1.2.0 (2026-12-05)

### Editing on the canvas
- **Multi-select:** Shift-click on the canvas and in Layers, drag a box on a frame to select layers, or on the empty canvas to select frames. ⌘A selects siblings or all frames. Restyling, aligning, moving, duplicating, hiding and deleting apply to everything selected. (#11)
- **Smart guides and snapping** to nearby layers, frames, layout grids and guides (hold ⌘ to skip). ⌥-hover shows distances. **Rulers** (⇧R) with guides you drag out of them, and **layout grids** per frame (⌃G). (#12)
- **Lock layers** (⇧⌘L): locked layers can't be clicked or dragged on the canvas, and agents leave them alone. (#17)
- **Per-corner radius**, with tokens allowed on each corner. (#18)
- Undo and redo buttons next to the zoom controls.

### Export
- **Export** a frame or layer as PNG or JPG (1×, 2×, 3×), PDF, SVG or a standalone HTML file, or every frame on a page at once (⇧⌘E). The output is the same at any canvas zoom. (#6)
- **Copy as React** or **React + Tailwind**, converted by the app without the agent. "Ask the agent to make a component" handles the harder cases. (#7)

### Assets
- **Shader fills:** 14 animated presets (gradients, noise, light rays, waves) with your own colours and speed. They fall back to a gradient without WebGPU and stand still with reduced motion. (#4)
- **Icon library:** Hugeicons and Lucide in a new Assets tab; click or drag to insert. Agents get the same icons with `canvas icon <name>`. (#5)
- **Font picker:** your project's fonts, recent fonts, installed fonts and Google Fonts. Picked Google Fonts are saved into the project, so they work offline. (#13)
- **Paste SVG** and designs from Figma ("Copy as SVG") as editable layers. (#16)

### Components and prototyping
- **Components:** turn layers into a main component in `components/` and place instances that update with it while keeping their own text and style changes. Includes a Components page, Go to main, Reset and Detach. (#8)
- **Prototyping:** link layers to frames with click, hover, press or delay triggers; open overlays (modal, bottom sheet, side panels); dissolve, push, move in and **Smart Animate**, with direction, easing (including spring) and duration. Also fixed headers and tab bars for scrolling frames, and named flows. Drag from a layer to a frame on the canvas to link it. (#9, #24)
- **Preview in the inspector:** a small player plays the selected layer's interaction and replays as you change the animation, so you can try animations without opening Present.
- **Present** (⌥⌘↵): click through your prototype in a phone or tablet frame, or full window for desktop. It can switch between layouts, start a flow, show hotspots and go full screen. (#9)

### Working with your agent
- **Comments** pinned to layers, and **Send to agent** to hand them over as tasks. (#10)
- **Version history:** local snapshots after agent edits and your own, with preview and restore of one frame or the whole project. Nothing goes into git. (#14)
- **Starter templates:** Landing page, Mobile app, Dashboard and Portfolio, with live previews in the New project dialog. (#15)

### Fixes
- The inspector's W and H fields no longer cut off their numbers, and its dropdown menus are no longer clipped by panels or the window edge.
- Edits sent at the same time no longer overwrite each other in the same file.

## 1.1.2 (2026-11-29)
- **macOS installs updates itself:** Shifty downloads new versions in the background and shows **Restart**. Keep it in Applications for this.
- The title-bar button now reads **Star on GitHub**.

## 1.1.1 (2026-11-29)
- **Star on GitHub** moved to the top-right of the title bar.
- In full screen on macOS, the title bar no longer leaves a gap where the window buttons were.

## 1.1.0 (2026-11-29)
- **Auto-update:** Shifty checks GitHub for new versions on launch and every few hours. Windows and Linux download them in the background and ask you to **Restart**; macOS shows a **Download** link. **Check for Updates** is in the app menu.
- **Star on GitHub** button in the title bar.

## 1.0.0 (2026-11-29)
The first release: a local-first design canvas that works with the AI agent you already use.
- **Bring your own agent:** Claude Code, Codex, Gemini CLI, Antigravity, aider or opencode run in a built-in terminal with your own login. No API keys, no MCP.
- **Files are the source of truth:** every frame is a plain HTML file in `design/`, styled with flexbox and `tokens.css`, and the canvas updates live as the agent writes.
- **Edit by hand:** select, move, resize and restyle on the canvas, written back to the HTML, with undo and redo.
- **Selection bridge:** select something and tell the agent "make this bigger".
- **Design mode:** brief, theme tokens and references for your project.
