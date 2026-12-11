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
        'src/host/**/*.ts',
        'src/packages/*/index.ts',
        'src/packages/*/lib/**/*.ts',
        'src/packages/*/lib/**/*.tsx',
        'src/client/**/*.ts',
        'src/client/**/*.tsx',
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
            'tests/shared/**/*.test.ts',
            'tests/host/**/*.test.ts',
            'tests/integration/**/*.test.ts',
          ],
        },
      },
      {
        extends: true,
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
