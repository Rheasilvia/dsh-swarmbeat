import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import * as zod from 'zod'

interface LoadedModuleRegistration {
  readonly id: string
  readonly factory: (req: (specifier: string) => unknown) => Record<string, unknown>
  readonly meta?: () => {
    readonly stylesheets?: Record<string, { readonly text: () => string }>
  }
}

describe('built DSH bundles', () => {
  it('emits window.__ModuleLoader__.load wrapper with compiled CSS Modules metadata and external platform modules', () => {
    const clientBundlePath = resolve(process.cwd(), 'lib/client.js')
    expect(existsSync(clientBundlePath)).toBe(true)

    const bundleSource = readFileSync(clientBundlePath, 'utf8')
    expect(bundleSource).not.toContain('node:fs')
    expect(bundleSource).not.toContain('node:child_process')
    expect(bundleSource).not.toContain('ZodObject')

    let registered: LoadedModuleRegistration | undefined
    const requestedModules: string[] = []

    const mockWindow = {
      __ModuleLoader__: {
        load(entry: LoadedModuleRegistration) {
          registered = entry
        },
      },
    }

    runInNewContext(bundleSource, { window: mockWindow })

    expect(registered).toBeDefined()
    if (registered === undefined) {
      throw new Error('Expected bundle to invoke window.__ModuleLoader__.load')
    }
    expect(registered.id).toBe('dsh-agy-swarm')

    const exportsObject = registered.factory((specifier) => {
      requestedModules.push(specifier)
      if (specifier === 'zod') {
        return zod
      }
      if (specifier === 'react/jsx-runtime') {
        return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') }
      }
      if (specifier === 'react') {
        return {
          createElement: () => null,
          useCallback: (fn: unknown) => fn,
          useEffect: () => undefined,
          useMemo: (fn: () => unknown) => fn(),
          useRef: (initial: unknown) => ({ current: initial }),
          useState: (initial: unknown) => [initial, () => undefined],
          useSyncExternalStore: (_sub: unknown, getSnap: () => unknown) => getSnap(),
        }
      }
      return {}
    })

    expect(requestedModules).toContain('react')
    expect(requestedModules).toContain('react/jsx-runtime')
    expect(requestedModules).toContain('zod')
    expect(Object.keys(exportsObject).sort()).toEqual(['apply', 'inject'])
    expect(exportsObject['inject']).toEqual(['slots', 'locale'])
    expect(typeof exportsObject['apply']).toBe('function')

    const metadata = registered.meta?.()
    expect(metadata?.stylesheets).toBeDefined()
    const cssEntries = Object.values(metadata?.stylesheets ?? {})
    expect(cssEntries.length).toBeGreaterThan(0)
    const firstCss = cssEntries[0]?.text() ?? ''
    expect(firstCss.length).toBeGreaterThan(0)
    expect(firstCss).not.toContain('/*')
  })

  it('builds non-empty host ESM bundles for index, tools, and commands', () => {
    for (const rel of ['lib/index.js', 'lib/tools.js', 'lib/commands.js']) {
      const fullPath = resolve(process.cwd(), rel)
      expect(existsSync(fullPath)).toBe(true)
      expect(statSync(fullPath).size).toBeGreaterThan(100)
    }
  })
})
