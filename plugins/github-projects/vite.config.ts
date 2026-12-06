import { defineConfig } from 'vite'

/** One file for the extension host to load, with everything it needs in it. */
export default defineConfig({
  build: {
    ssr: 'src/index.ts',
    outDir: 'dist',
    // The types are written there too.
    emptyOutDir: false,
    target: 'node24',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'host.js' } },
  },
  ssr: { noExternal: true },
})
