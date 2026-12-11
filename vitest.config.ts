import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    coverage: {
      provider: 'v8',
      include: [
        'src/shared/**/*.ts',
        'src/host/{board,wake,workspace,swarm}/**/*.ts',
        'src/packages/*/index.ts',
        'src/packages/*/lib/**/*.ts',
        'src/packages/*/lib/**/*.tsx',
      ],
      exclude: ['src/packages/**/tests/**'],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'tests/host/**/*.test.ts',
            'src/packages/host/tests/**/*.test.ts',
            'tests/shared/**/*.test.ts',
            'tests/*.test.ts',
          ],
        },
      },
      {
        extends: true,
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
