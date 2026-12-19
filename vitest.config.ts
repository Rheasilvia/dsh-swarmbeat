import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

function markdownTextPlugin(): Plugin {
  return {
    name: 'dsh-swarmbeat-markdown-text',
    enforce: 'pre',
    async load(id: string) {
      const cleanId = id.split('?')[0] ?? id
      if (!cleanId.endsWith('.md')) return null
      const content = await readFile(cleanId, 'utf8')
      return {
        code: `export default ${JSON.stringify(content)};`,
        map: null,
      }
    },
  }
}

export default defineConfig({
  plugins: [markdownTextPlugin()],
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.tsx'],
      exclude: ['src/css-modules.d.ts', 'src/markdown.d.ts', 'src/svg-raw.d.ts'],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          exclude: ['**/node_modules/**', '**/.venv/**'],
          include: [
            'tests/shared/**/*.test.ts',
            'tests/host/**/*.test.ts',
            'tests/integration/**/*.test.ts',
          ],
        },
      },
      {
        extends: true,
        resolve: {
          alias: {
            '@deepseek-ai/dsh-client-ui-primitives/client': resolve(
              import.meta.dirname,
              'tests/client/helpers/DshPrimitivesStub.tsx',
            ),
          },
        },
        test: {
          name: 'client',
          environment: 'jsdom',
          setupFiles: ['./vitest.client.setup.ts'],
          include: ['tests/client/**/*.test.tsx', 'tests/playground/**/*.test.tsx'],
          css: {
            modules: {
              classNameStrategy: 'non-scoped',
            },
          },
        },
      },
    ],
  },
})
