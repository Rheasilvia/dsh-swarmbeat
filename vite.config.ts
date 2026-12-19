import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import {
  ATELIER_ASSET_FILES,
  hydrateCompareStageHtml,
  resolveAtelierManifest,
} from './playground/src/atelier-manifest.ts'

const ATELIER_ASSETS_DIR = resolve(import.meta.dirname, 'playground/src/assets/atelier')

function atelierMockAssetsPlugin(): Plugin {
  return {
    name: 'atelier-mock-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next()
          return
        }
        const parsed = new URL(req.url ?? '', 'http://localhost')
        if (parsed.pathname !== '/api/agy-swarm/stage/content') {
          next()
          return
        }
        const artifactId = parsed.searchParams.get('artifactId') ?? ''
        const match = resolveAtelierManifest(artifactId)
        if (match === null) {
          next()
          return
        }
        res.statusCode = match.status
        res.setHeader('Content-Type', match.contentType)
        if (req.method === 'HEAD') {
          res.end()
          return
        }
        if (match.kind === 'inline') {
          res.end(match.body)
          return
        }
        const rawBody = readFileSync(
          resolve(ATELIER_ASSETS_DIR, ATELIER_ASSET_FILES[match.assetKey]),
          'utf8',
        )
        const body = match.embedCompareSvg
          ? hydrateCompareStageHtml(
              rawBody,
              readFileSync(resolve(ATELIER_ASSETS_DIR, ATELIER_ASSET_FILES.beforeAfter), 'utf8'),
            )
          : rawBody
        res.end(body)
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
