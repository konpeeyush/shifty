# Contributing to Shifty

Thanks for helping out. This guide covers how to report problems, propose changes and get a pull
request merged.

## Before you start

- **Bugs:** search [existing issues](https://github.com/konpeeyush/shifty/issues) first, then open a
  bug report with your OS, Shifty version, agent CLI and steps to reproduce.
- **Features:** open a feature request or a discussion before writing a large change, so we can agree
  on the approach first. Small fixes can go straight to a pull request.
- **Security issues:** don't open a public issue; see [SECURITY.md](SECURITY.md).

## Set up

```bash
git clone https://github.com/<you>/shifty.git
cd shifty
npm install
npm run dev:demo
```

Node.js 22 is required. `node-pty` is a native module, so you need a C++ toolchain: Xcode Command Line
Tools on macOS, `build-essential` and `python3` on Linux, Visual Studio Build Tools on Windows.

## Project layout

| Path | What's there |
| --- | --- |
| `src/main/` | Electron main process: window, file watching, terminal (node-pty), edits written back to HTML |
| `src/preload/` | The `window.api` bridge between main and renderer |
| `src/renderer/` | React UI: canvas, layers, inspector, terminal sidebar |
| `src/shared/` | Types shared by both sides |
| `examples/Welcome to Shifty!/` | Sample project used by `npm run dev:demo` |
| `PLAN.md` | Architecture, design decisions and roadmap |

## Principles

Read the "Decisions" in [PLAN.md](PLAN.md) before proposing big changes. In short:

- **No API keys and no MCP.** The AI is the user's own CLI agent running in the terminal sidebar.
- **Files are the source of truth.** Design files are plain HTML with inline flex styles and
  `tokens.css`; the app watches and renders them.
- **Deterministic work belongs in code,** not in the agent's prompt, to keep token use low.
- **UI:** match the existing Figma-like look; custom controls rather than native ones.

## Pull requests

1. Fork the repo and create a branch from `main` (`fix/terminal-resize`, `feat/export-svg`).
2. Keep each pull request to one change, and keep it small enough to review.
3. Run `npm run typecheck` and try your change in the app (`npm run dev:demo`).
4. For UI changes, add a screenshot or short recording to the pull request.
5. If you touch the terminal or packaging, say which OS you tested on.

CI runs a typecheck and a build on macOS, Windows and Linux for every pull request.

### Commit messages

Write short, imperative subjects ("Fix layer drag on Windows", not "fixed stuff"), under ~70
characters, with a body explaining *why* when it isn't obvious.

## Releases (maintainers)

1. Bump `version` in `package.json` and commit.
2. Tag it: `git tag v1.2.3 && git push origin v1.2.3`.
3. The Release workflow builds macOS (arm64 + x64), Windows (x64 + arm64) and Linux (x64 + arm64) and
   uploads them to a draft release. Check the files, write the notes and publish it.

## License

Shifty is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). By
contributing you agree that your contributions are licensed under the same license.
