import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    coverage: {
      provider: 'v8',
      include: [
        'src/packages/*/index.ts',
        'src/packages/*/lib/**/*.ts',
        'src/packages/*/lib/**/*.tsx',
      ],
      exclude: ['src/packages/**/tests/**'],
    },
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'src/packages/{protocol,board,wake,workspace,swarm,host}/tests/**/*.test.ts',
            'tests/**/*.test.ts',
          ],
        },
      },
      {
        test: {
          name: 'client',
          environment: 'jsdom',
          setupFiles: ['./vitest.client.setup.ts'],
          include: ['src/packages/client/tests/**/*.test.tsx'],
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
