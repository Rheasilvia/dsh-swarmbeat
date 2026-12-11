import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'playground',
  plugins: [react()],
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
