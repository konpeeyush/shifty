# Changelog

What changed in each version of Shifty. Downloads and upgrade notes are on the
[Releases](https://github.com/konpeeyush/shifty/releases) page.

## 1.5.0 (2026-12-16)

### Shader fills no longer slow the app down (#33)
- **Frames update in place.** When a file changes on disk (the agent, Sync, your own structural edits) the canvas patches the frame instead of reloading it: no flash, scroll and selection survive, and shader fills keep running. A `tokens.css` change only swaps the stylesheet.
- **Changing a shader's colours or speed updates the running shader** instead of rebuilding it on every pointer move.
- **Shaders pause when you can't see them:** off-screen frames, zoomed-out frames below 12 %, Home and Design mode, Present, and a hidden window. They also hold still while you zoom or pan the canvas and resume the moment it stops, so zooming stays smooth. Thumbnails and previews (Home, templates, components, Ask, History, Changes, the prototype preview) draw one frame and stop.
- **Shaders render at the size they show.** A frame at 25 % zoom renders its shaders at a quarter of the pixels.
- **View → Animated Fills** turns shader animation off and on for the whole app (remembered).
- A removed shader fill now releases its GPU resources.

### Direct manipulation on the canvas (#34)
- **Resize from any edge or corner.** Shift keeps the proportions, Alt resizes from the centre and ⌘ turns snapping off. Only the edges you drag snap. A text layer keeps hugging its height unless you drag its top or bottom edge. Frames resize from every edge too.
- **Rotate** with the grips just outside a layer's corners. Hold Shift to snap to 15°.
- **Padding, gap and radius handles** on the selected layer. They snap to your spacing and radius tokens; hold ⌘ for any value, or Alt on a corner to round just that one.
- **Drag a layer into any container or another frame.** A blue outline shows where it will land and a line shows where in the order. Near the edge of a card or chip the layer goes beside it, not into it. Hold Alt to drop a copy. A move to another frame is one undo step.
- **Arrow keys reorder** a layer in its auto layout (Shift moves it to the start or end), and **⌘-arrows resize** it (Shift for steps of 10).
- Resizing several layers scales each of them, and Esc cancels any drag.
- Layers positioned from the right or bottom stay anchored there when you move or resize them.
- Padding and gap handles appear only where they apply. Point at a layer's padding to adjust it, or at the space between two items of an auto layout that has a gap. Sides without padding, layouts without a gap, and layouts spaced out by `space-between` get no handle.
- **Dragging a frame is smooth:** the frame stays under the pointer instead of trailing behind it, also with heavy frames.

### Layers panel (#35)
- **Drag layers anywhere from the list:** into another container, another frame or a component, several at once when they're selected. Hold Alt to drop copies. Closed layers open when you hover over them, and the list scrolls when you drag near its edge.
- **Rename in place:** double-click a layer or frame (or press Enter). Esc cancels, and an empty name goes back to the default.
- **Hide and lock from the row:** the eye and lock show on hover, and stay visible while they're on. Alt-click the eye to show only that layer among its siblings.
- **Keyboard:** ↑ and ↓ walk the list (Shift adds to the selection), ← and → close and open layers, Enter renames, and Tab jumps to the next sibling.
- **Find a layer** by name, text or tag with the new search box. ↓ and ↑ step through the matches.
- Rows show auto layout direction, absolute and fixed position, clipping, prototype links, shader fills and open comments. The selected layer's row scrolls into view, Alt-click on an arrow opens or closes every level, and **Collapse all** closes everything.

### Inspector (#36)
- **Gradient and image fills.** A layer's Fill is now a list: linear, radial and conic gradients with any number of stops, and images with Fill, Fit, Tile or Stretch. Token colours stay tokens.
- **Stroke, shadows and filters:** stroke width per side and dashed or dotted styles, several drop and inner shadows, and blur, brightness, contrast, saturation, grayscale and background blur.
- **Size and position:** lock the aspect ratio, flip horizontally or vertically, and set min and max width and height. Absolute layers get **Constraints**: pin to the left, right, both sides or the centre, or scale with the parent. Stacking order is set there too.
- **Text:** italic, underline, strikethrough, letter case, truncation (one line or 2–5 lines, then …) and no wrap. While you edit text on the canvas, make the selected words bold, italic, underlined, struck through or a different colour, or press ⌘B, ⌘I, ⌘U or ⇧⌘X.
- **Images and elements:** change an image's file, alt text and how it fills its box. Change a layer's HTML tag, set a link and whether it opens in a new tab, an input's type and placeholder, a tooltip, a screen reader label and the cursor.
- **Edit HTML** in the Code section opens the layer's markup; Apply writes it back as one undo step.
- With several layers selected, fields that differ show **Mixed**. The **+** beside a colour or size turns that value into a new token.

### Vectors: icons and SVG shapes (#28)
- **An SVG's shapes are layers.** An icon's paths (and the shapes of any inline SVG) are listed under it in the Layers panel. Double-click an icon to select the shape under the pointer; then a click picks its other shapes.
- **Edit points.** Double-click a path, polygon or line (or press Enter, or use **Edit points** in the Inspector) to see its anchor points and bézier handles. Drag a point to reshape it; its handles move with it. Shift keeps the move straight, Delete removes a point, and Esc or Enter finishes. A drawn polygon or star opens its points directly.
- **Add points.** While editing points, a dot follows the pointer along the outline; click to add a point there (and drag to place it). Curves are split where the point goes, so the shape keeps its look.
- **Pen tool (P).** Click to place corner points, or press and drag to pull out a smooth point's handles (⇧ keeps angles to 45°). Click the first point to close the path; Enter or Esc finishes an open one, and Delete takes back the last point. The path becomes a new vector layer, ready to edit like any other.
- **Continue an open path with the pen.** Select one of its end points while editing points and press P, or pick the pen with the path selected and click one of its ends. New points carry on from there; clicking the path's other end closes it.
- **A drawn path's box follows its points.** When a point of a path drawn with the pen moves past its box, or the pen adds points outside it, the layer's box grows (or shrinks) to fit the path again.
- **Shadows** in the Inspector are easier to read: each shadow starts with a Drop shadow / Inner shadow menu, and its values are labelled X, Y, Blur and Spread on two rows.
- The Inspector no longer offers **Radius** for an SVG drawing (it would only round the empty box around it). It still shows when the SVG has a background or a border, which a radius does round.
- Fixed: editing an SVG attribute written in mixed case, like `viewBox`, added a second copy of the attribute instead of changing it.
- **Join the ends of an open path.** While editing points, drag an end point onto the other end: it snaps there and the path closes, with the two ends becoming one point. **Close path** in the Inspector closes it with a straight line. The Points controls now also show when the whole SVG of a single path is selected, as after drawing with the pen.
- **Corner and smooth points.** Double-click a point, or use **Corner** / **Smooth** in the Inspector, to switch it. A smooth point gets handles on one line; dragging one handle turns the other with it, and ⌥-drag moves a handle on its own. Handles that sit on their point are hidden.
- **Move and resize a shape inside an SVG** by dragging it or its corners. The edit goes into the shape's own points, so the file stays plain SVG.
- **Fill and Stroke change the drawing.** For an icon or a shape inside an SVG, the Inspector's Fill and Stroke set the shapes' own fill, stroke colour and stroke width, even when each path sets its own `stroke`. The CSS background and border of an `<svg>` are listed separately, as Background and Border.
- **Stroke caps, joins and dashes for vectors.** An icon's or shape's Stroke now has Solid, Dashed or Dotted (with Dash and Gap lengths), and Butt, Round or Square caps and Miter, Round or Bevel joins.
- **Gradient fills on SVG shapes.** Switch a shape's Fill to Gradient for a linear or radial gradient with any number of stops. The gradient is written into the SVG itself, and going back to Solid removes it again.
- **View box** for an SVG: set its X, Y, width and height, choose Fit, Fill or Stretch for how the drawing sits in its box, or **Fit to content** to crop the view box to the drawing.
- **Swap icon.** Select an icon and pick **Swap icon** to search your project's icon set and replace it; the new icon keeps the stroke width and colour.
- Fixed: SVG elements written in mixed case, like `linearGradient`, couldn't be changed or removed from the Inspector.
- **Pencil.** Pick it from the menu beside the pen and draw freehand: the stroke becomes a smooth vector path with only as many points as it needs. End it on its start to close it. The pencil stays picked, so you can keep drawing.
- **Flatten (⌘E).** Combine the selected vectors and shapes into one path. It works across drawn rectangles, ellipses, polygons, stars and icons. One shape on its own (a star, a rectangle, a circle inside an icon) is converted to a path you can edit point by point. It's also in the Object menu and the right-click menu.
- **Round corners.** In the Points section, set a radius and pick **Round corners** to round the selected point, or every corner between two straight sides.
- **Simplify** redraws a path with fewer points and keeps its shape.
- **Booleans.** Select two or more vectors or shapes and pick **Union**, **Subtract**, **Intersect** or **Exclude** in the Inspector (or press ⌥⇧U, ⌥⇧S, ⌥⇧I, ⌥⇧X). The result is one path, painted like the bottom-most shape; Subtract takes the others away from it. They're also in the Object menu and the right-click menu.
- **Outline stroke (⌥⌘O).** Turns a stroke into a filled shape, with its caps, joins and dashes, so it scales like any other shape. A shape with a fill keeps it, with the outlined stroke on top. It's under Stroke in the Inspector and in the menus.
- **Drop SVG files** onto a frame to get an inline SVG you can edit, not an image. Files over 200 KB still go in as an image.
- **SVGs from design tools come in clean**, dropped or pasted: scripts and editor leftovers go, `<style>` rules move onto the shapes they style, and ids get a unique prefix, so two SVGs on one page never share a gradient by accident. A dropped file's layer is named after the file.
- **SVG export of a vector** (an icon, a shape, a path) writes a plain SVG of the drawing instead of a web page wrapped in an SVG. Colours from `currentColor` and tokens are filled in, Shifty's own attributes are left out, and strokes aren't cut off at the edge.
- **For your agent:** `canvas svg <file>` prints an SVG file cleaned for a page, and `canvas shape star --points 6` (or rect, ellipse, line, arrow, polygon) prints the markup the shape tools draw, so the shape controls work on it. Ask also says what a selected vector is, such as "star, 5 points" or "path in an SVG".

### Shapes (#29)
- **Draw shapes by dragging.** Drag out a rectangle, ellipse, line, arrow, polygon or star, or click to place one at a default size. Shift draws a square or circle (and snaps lines to 45°), and Alt draws from the centre. The size shows while you draw.
- **More shapes** in the toolbar's shape menu: Rectangle (R), Ellipse (O), Line (L), Arrow (⇧L), Polygon and Star. The button keeps the last shape you used.
- **Polygons and stars** have their own controls in the Inspector: the fill colour, the number of sides or points, and the star's inner ratio. An arrow's colour is under Stroke.
- **Move layers freely** in a container without auto layout. The first drag turns the layer into an absolute layer right where it is, so it follows the pointer instead of only changing places in the order. Esc puts it back.
- **New frames start without auto layout**, as in Figma, so shapes you draw in them stay where you draw them. Turn auto layout on under Layout when you want it.
- Drawing on the empty canvas outside a frame now says why nothing appears: shapes go inside a frame.
- **Drag several selected layers from anywhere inside their selection box**, including the gaps between them, as in Figma.
- Polygons and stars fill their box, so a triangle's box ends at its base.
- **Scale tool (K).** Resizes any layer, group or frame with its proportions kept, from a corner or an edge. Pick it from the menu next to Move.
- **Stroke** in the Inspector is easier to read: the colour comes first, then the width, the style (with a preview of each line) and the per-side toggle.

### Work together on GitHub: layers, merges, pull requests and previews (#32)
- **See what changed, layer by layer.** Source control lists each frame's changed layers, like "Headline › font-size 64 → 72". The same change on several alike layers (five list rows) is one line, marked ×5. Click one to select it on the canvas. The changed layers are outlined on the canvas while the panel is open (the eye turns this off).
- **Before and after as one picture.** A changed frame or image opens as one full frame with a slider: the saved version on one side of the line, the current one on the other. Pick a changed layer in the list to zoom to it, or use −, +, Fit, scroll and pinch. Visual changes (shapes, shaders, images) are only shown, never as code; only text files such as tokens get a line diff.
- **Sync merges per layer.** Two people editing different layers, or different properties of the same layer, no longer conflict. Layers keep a short id, added when you save a version in a GitHub project.
- **Resolve conflicts on the canvas.** When you both changed the same thing, Resolve shows the current version (yours) and the incoming one (from GitHub) with the slider, zoomed to the conflicting layer, and the result in its own tab. Pick Current or Incoming for each property or layer, or for all of them at once. The merge waits until you finish or cancel it.
- **Compare two branches** from the branch menu, with the same slider: what differs now, or only what one branch changed since it split off, with the changed layers listed and outlined.
- **Pull requests from Shifty.** Source control shows your branch's pull request with its status, checks and reviews. Without one, Open pull request sends the branch and writes a description that lists the changed frames and layers.
- **Publish preview.** A view-only site of your frames and prototype on GitHub Pages, for people who don't have Shifty: frame links, overlays and transitions work as in Present. Update it from Source control. Shared comments and pull requests link to the frame in it. The preview has a public address, even when the repository is private; it holds only the design, components and assets folders, `tokens.css` and other files your frames load.

### Fixes
- **Present** no longer crashes when it opens a desktop frame.

## 1.4.0 (2026-12-06)

### Work together on GitHub
- **Source control:** a new view in the left sidebar. See what changed since the last version (click a file to compare it, or Discard it), **Save version**, and **Sync** with GitHub. Switch or create branches from the bar at the bottom, and browse earlier versions with their authors.
- **Sign in with GitHub** from the account button at the bottom of the sidebar: Shifty shows a code to enter on github.com. If you're already signed in with the GitHub CLI, Shifty uses that.
- **Projects on GitHub:** New project can create a private or public repository for you, and **File → Open from GitHub** downloads one of your repositories and opens it.
- **Comments as GitHub issues:** in a project on GitHub each comment becomes an issue, so the whole team sees it. Replies, resolving, editing and deleting follow the issue, and teammates' comments show up on the canvas when you open the project, Sync or open Comments. Comments made before linking can be shared or kept on your computer. The panel has Open and Resolved tabs.

### Canvas and panels
- **Ask** opens in the middle of the canvas, with the rest blurred and a sharp preview of what you selected. Tall selections sit beside the prompt. You can now ask about a whole frame, not only a layer.
- **Assets:** Components and Icons fold open and closed like Source control. Icons have categories and a Recent list, and **Show more icons** loads the rest.
- Larger agent logos in the hidden agent panel's floating bar.

### License
- **Shifty is now licensed under the GNU AGPL v3.0** (AGPL-3.0-only). You can still use it for anything, including commercial work. Anyone who distributes a modified Shifty, or runs one as an online service, has to share its source under the same license. Your designs aren't affected. Versions up to and including 1.3.0 stay available under the MIT License.
- "Shifty" and the chameleon logo aren't licensed for forks; see the README.

## 1.3.0 (2026-12-06)

### Working with your agent
- **Node ids:** a layer you hand to the agent (Ask, Send comments, Copy) gets a short id such as `n7k2` in its HTML. The agent runs `canvas node n7k2` to get the layer's file, path, tokens, CSS and HTML, and the id stays on the layer while files change, through undo and redo too.
- **Copy and paste by reference:** ⌘C copies a short reference to the layer rather than its whole HTML, so it's easy to paste into the agent's prompt. ⌘V on the canvas still pastes the layer. Copy as → HTML gives you the markup.
- **Several sessions per agent:** the agent panel has tabs, and + opens another session of any agent or a plain terminal.
- **A cleaner agent panel:** the side rail is gone. Hide the panel from its header, and a small floating pill brings it back.
- The Ask bar names the agent it sends to, and / opens it.

### App
- **What's new** shows what changed after each update, and a support window links to the GitHub repo and Buy Me a Coffee.
- **App menu** with File, Edit, View, Tools, Object and Help. Every menu item runs the same action as its shortcut, and checkmarks follow the app.
- The collapsed left sidebar is now a small floating pill.
- **Present** loads the next screens ahead of time, so clicking through a prototype doesn't wait for them to load.

### Fixes
- Asking an agent whose tab is already open sends the prompt. Claude Code used to take it as pasted text and wait for Enter.
- Pasted layers, duplicates, component instances and exports (HTML and SVG) no longer copy node ids.
- `canvas node` keeps `url(...)` values with semicolons, such as data URIs, in one piece.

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
