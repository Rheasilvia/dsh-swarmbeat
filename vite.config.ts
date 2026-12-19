import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { resolveAtelierMockAsset } from './playground/src/atelier-artwork.ts'

function atelierMockAssetsPlugin(): Plugin {
  return {
    name: 'atelier-mock-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? ''
        if (!rawUrl.startsWith('/api/agy-swarm/stage/content')) {
          next()
          return
        }
        const parsed = new URL(rawUrl, 'http://localhost')
        const artifactId = parsed.searchParams.get('artifactId') ?? ''
        const asset = resolveAtelierMockAsset(artifactId)
        if (asset === null) {
          next()
          return
        }
        res.statusCode = asset.status
        res.setHeader('Content-Type', asset.contentType)
        res.end(req.method === 'HEAD' ? undefined : asset.body)
      })
    },
  }
}

export default defineConfig({
  root: 'playground',
  plugins: [react(), atelierMockAssetsPlugin()],
  resolve: {
    tsconfigPaths: true,
  },
  envPrefix: 'VITE_',
  server: {
    port: 4174,
  },
  build: {
    outDir: '../dist/playground',
    emptyOutDir: true,
    sourcemap: false,
  },
})
