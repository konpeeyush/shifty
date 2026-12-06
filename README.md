<p align="center">
  <img src="build/icon.png" width="128" alt="Shifty icon">
</p>

<h1 align="center">Shifty</h1>

<p align="center">
  A local-first design canvas that works with the AI agent you already use.<br>
  Claude Code, Codex, Gemini CLI, Antigravity, aider or opencode run in a built-in terminal next to your canvas.
</p>

<p align="center">
  <a href="https://github.com/konpeeyush/shifty/releases/latest">Download</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="LICENSE">AGPL-3.0 License</a>
</p>

<p align="center">
  <a href="https://buymeacoffee.com/konpeeyush"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="48"></a>
</p>

<p align="center">
  <img src="docs/demo.gif" width="960" alt="Shifty demo: select the hero on the canvas, ask Claude Code to swap the blue sky for a sunset gradient, and the canvas updates live">
</p>

---

## Why Shifty

- **Bring your own agent.** No API keys, no MCP server, no extra subscription. Shifty embeds a real
  terminal (xterm.js + node-pty) and runs your CLI agent in it, with your own login.
- **Files are the source of truth.** Every artboard is a plain HTML file in `design/`, styled with
  inline flexbox and CSS variables from `tokens.css`. The canvas watches the folder and updates as the
  agent writes.
- **Edit by hand too.** Select, move, resize and restyle on the canvas; changes are written back to the
  HTML, with undo and redo.
- **Light on tokens.** The agent writes a whole screen in one file write and reads small JSON for the
  current selection, instead of dozens of tool calls and screenshots.

## Download

Get the latest build from [Releases](https://github.com/konpeeyush/shifty/releases/latest):

| Platform | File |
| --- | --- |
| macOS, Apple silicon (M1 and later) | `Shifty-x.y.z-mac-arm64.dmg` |
| macOS, Intel | `Shifty-x.y.z-mac-x64.dmg` |
| Windows (x64 / ARM) | `Shifty-x.y.z-win-x64-setup.exe` / `…-win-arm64-setup.exe` |
| Linux (x64 / ARM) | `.AppImage` or `.deb` |

**macOS: first launch.** Shifty isn't notarised by Apple yet, so macOS will say it can't verify the
developer. Right-click the app in Applications and choose **Open**, then **Open** again (or allow it in
System Settings → Privacy & Security). You only need to do this once. If macOS says the app is
"damaged", run `xattr -cr /Applications/Shifty.app`.

**Windows.** The installer isn't code-signed yet; in the SmartScreen prompt choose **More info → Run
anyway**.

**Linux.** Make the AppImage executable (`chmod +x Shifty-*.AppImage`) and run it, or install the
`.deb` with `sudo apt install ./Shifty-*.deb`.

**Updates.** Shifty checks GitHub for new versions. On Windows and Linux it downloads them in the
background and asks you to restart. On macOS it tells you a new version is out and links to the
download (automatic install needs an Apple-signed app). You can also use **Check for Updates** in the
app menu (macOS) or the Help menu.

You also need at least one agent CLI installed and signed in, for example
[Claude Code](https://docs.claude.com/en/docs/claude-code) or [Codex](https://github.com/openai/codex).
Shifty detects the ones on your `PATH`.

## How it works

```
project/
  design/*.html          one file per artboard (source of truth)
  tokens.css             design tokens as CSS variables
  CLAUDE.md / AGENTS.md  rules Shifty writes for the agent
  .canvas/selection.json what you have selected right now
```

Open a folder, click **Set up** to add the rules file and starter tokens, pick your agent in the
sidebar and ask for a screen. Select something on the canvas and say "make this bigger": the agent
reads your selection from `.canvas/selection.json`.

## Develop

Requirements: Node.js 22 and npm. On Windows, the Visual Studio Build Tools (C++ workload) are needed
to build `node-pty`.

```bash
git clone https://github.com/konpeeyush/shifty.git
cd shifty
npm install
npm run dev:demo   # opens the example project, examples/Welcome to Shifty!
```

| Script | What it does |
| --- | --- |
| `npm run dev` | Run the app with hot reload |
| `npm run typecheck` | TypeScript check |
| `npm run dist:mac` | Build macOS DMG + zip for Apple silicon and Intel |
| `npm run dist:win` / `dist:linux` | Build for Windows / Linux (on that OS) |

If Electron fails with "Electron uninstall" after `npm install`, run
`node node_modules/electron/install.js && npx electron-rebuild -f -w node-pty`.

Stack: Electron, React, TypeScript, electron-vite, xterm.js, node-pty, chokidar, parse5. The design
notes and roadmap live in [PLAN.md](PLAN.md).

## Contributing

Bug reports, ideas and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and
please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Support Shifty

Shifty is free and open source, and it will stay that way. If it saves you time and you'd like to
help keep it going, you can [buy me a coffee](https://buymeacoffee.com/konpeeyush). Starring the repo
and sharing it help too.

## License

Shifty is free and open source under the [GNU Affero General Public License v3.0](LICENSE)
(AGPL-3.0-only). Copyright © 2026 konpeeyush.

In short: you can use Shifty for anything, including commercial work, and you can study, change and
share it. If you distribute a modified version, or let people use one over a network, you must make
its full source available under the same license. The designs you make with Shifty are yours and
aren't covered by this license.

Versions up to and including 1.3.0 were released under the MIT License and stay available under it.

### Name and logo

The license covers the code, not the brand. "Shifty" and the chameleon logo are the project's
trademarks: forks and redistributed versions need their own name and logo, and shouldn't suggest
they're the official app.
