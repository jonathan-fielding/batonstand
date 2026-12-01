import { cpSync } from 'node:fs'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

// Workspace packages and npm modules are devDependencies, so electron-vite bundles them.
// Only native addons stay external, as runtime `dependencies` (better-sqlite3).
const here = (path: string) => resolve(import.meta.dirname, path)

// `pnpm package:debug` sets BATON_DEBUG_BUILD=1: a packaged build for tests, which allows remote
// debugging and test hooks. Release builds compile those paths out.
const debugBuild = process.env.BATON_DEBUG_BUILD === '1'

/** Copies the backend's SQL migrations next to the backend bundle, where it looks for them. */
const copyMigrations = {
  name: 'batonstand:copy-migrations',
  closeBundle() {
    cpSync(here('../../packages/backend/drizzle'), here('out/main/drizzle'), { recursive: true })
  },
}

/** How xterm.js colours a cell when it draws without WebGL. */
const STYLE_ATTRIBUTE =
  /([\w$]+)\.setAttribute\("style",`\$\{\1\.getAttribute\("style"\)\|\|""\}\$\{([\w$]+)\};`\)/g

/**
 * Without WebGL, xterm.js writes `style` attributes, which the page's content security policy
 * blocks, so colours are lost. This has it set the same styles from script, which the policy
 * allows. The build fails if an xterm.js update changes that code.
 */
function terminalStyles() {
  let changed = false
  return {
    name: 'batonstand:terminal-styles',
    transform(code: string, id: string) {
      if (!id.includes('/@xterm/xterm/lib/xterm.mjs')) return undefined
      const next = code.replace(STYLE_ATTRIBUTE, (_all, element: string, style: string) => {
        changed = true
        return `${element}.style.cssText+=\`\${${style}};\``
      })
      return { code: next, map: null }
    },
    buildEnd(error?: Error) {
      if (!error && !changed)
        throw new Error('xterm.js’s style code has changed: see terminalStyles')
    },
  }
}

export default defineConfig({
  main: {
    define: { __BATON_DEBUG_BUILD__: JSON.stringify(debugBuild) },
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: {
          index: here('src/main/index.ts'),
          backend: here('../../packages/backend/src/main.ts'),
          'db-worker': here('../../packages/backend/src/db/worker.ts'),
          'search-worker': here('../../packages/backend/src/files/search-worker.ts'),
          'extension-host': here('../../packages/backend/src/extensions/host/main.ts'),
        },
      },
    },
    plugins: [copyMigrations],
  },
  preload: {
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: { index: here('src/preload/index.ts') },
        // Sandboxed preload scripts must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: here('src/renderer'),
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: {
          index: here('src/renderer/index.html'),
          // The transcript gallery is for tests and development only.
          ...(debugBuild ? { gallery: here('src/renderer/gallery.html') } : {}),
        },
      },
    },
    plugins: [terminalStyles(), react(), tailwindcss()],
  },
})
