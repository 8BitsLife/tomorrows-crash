import { mkdirSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** Development only: lets dev/capture.html store detector output as a sample. */
const saveSamples = (): Plugin => ({
  name: 'save-samples', apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__save', (req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; return res.end() }
      const name = basename(new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? '')
      if (!/^[a-z0-9-]+\.json$/.test(name)) { res.statusCode = 400; return res.end() }
      const parts: Buffer[] = []
      req.on('data', c => parts.push(c)).on('end', () => { mkdirSync('public/samples', { recursive: true }); writeFileSync('public/samples/' + name, Buffer.concat(parts)); res.end('ok') })
    })
  },
})

export default defineConfig({
  base: './',
  plugins: [react(), saveSamples()],
  worker: { format: 'es' },
  // Long captures must not be interrupted by edits.
  server: process.env.STILL ? { hmr: false, watch: null } : {},
  cacheDir: process.env.STILL ? 'node_modules/.vite-still' : undefined,
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
})
