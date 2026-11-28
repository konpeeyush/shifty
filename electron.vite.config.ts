import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Defaults: src/main/index.ts, src/preload/index.ts, src/renderer/index.html.
// Dependencies (node-pty, chokidar) are externalized for main/preload.
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react()]
  }
})
