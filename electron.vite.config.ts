import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'

/**
 * `import runtime from 'virtual:shifty-shaders-runtime'` (main process): the shader runtime
 * (src/runtime/shaders.ts + the Shaders engine) bundled into one browser script, as a string.
 * The app writes it into projects as assets/shifty-shaders.js.
 */
function shaderRuntime(): Plugin {
  const id = 'virtual:shifty-shaders-runtime'
  return {
    name: 'shifty-shaders-runtime',
    resolveId: (source) => (source === id ? '\0' + id : null),
    async load(source) {
      if (source !== '\0' + id) return null
      const entry = resolve(__dirname, 'src/runtime/shaders.ts')
      this.addWatchFile(entry)
      const { build } = await import('vite')
      const out = await build({
        configFile: false,
        logLevel: 'warn',
        // The engine checks process.env.NODE_ENV; there is no `process` in a browser.
        define: { 'process.env.NODE_ENV': JSON.stringify('production') },
        build: {
          write: false,
          minify: true,
          emptyOutDir: false,
          lib: { entry, formats: ['iife'], name: 'ShiftyShaders', fileName: () => 'shifty-shaders.js' }
        }
      })
      const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : []))
      const code = chunks.find((c) => c.type === 'chunk')?.code
      if (!code) throw new Error('shader runtime build produced no code')
      return `export default ${JSON.stringify(code)}`
    }
  }
}

/**
 * `import wasm from 'virtual:pathkit-wasm'` (renderer): Skia's PathKit wasm (booleans, outline
 * stroke) as a base64 string. The packaged app loads its pages from file://, where fetch can't
 * read the .wasm, so the bytes travel inside the bundle.
 */
function pathKitWasm(): Plugin {
  const id = 'virtual:pathkit-wasm'
  return {
    name: 'shifty-pathkit-wasm',
    resolveId: (source) => (source === id ? '\0' + id : null),
    load(source) {
      if (source !== '\0' + id) return null
      const file = resolve(__dirname, 'node_modules/pathkit-wasm/bin/pathkit.wasm')
      return `export default ${JSON.stringify(readFileSync(file).toString('base64'))}`
    }
  }
}

// Defaults: src/main/index.ts, src/preload/index.ts, src/renderer/index.html.
// Dependencies (node-pty, chokidar) are externalized for main/preload.
export default defineConfig({
  main: {
    plugins: [shaderRuntime()]
  },
  preload: {},
  renderer: {
    plugins: [react(), pathKitWasm()]
  }
})
