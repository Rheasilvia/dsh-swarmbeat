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
    expect(bundleSource).not.toContain('@tanstack/virtual-core')
    expect(bundleSource).not.toContain('SWARM_SCENARIO_FIXTURES')
    expect(bundleSource).not.toContain('playground.overviewSampleError')
    expect(bundleSource).not.toContain('dsh-agy-swarm UI Playground')
    expect(bundleSource).not.toContain('axe-core')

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
      if (specifier === '@tanstack/react-virtual') {
        return {
          elementScroll: () => undefined,
          observeElementRect: () => () => undefined,
          useVirtualizer: () => ({
            getTotalSize: () => 0,
            getVirtualItems: () => [],
            measureElement: () => undefined,
            scrollToIndex: () => undefined,
          }),
        }
      }
      if (specifier === 'react/jsx-runtime') {
        return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') }
      }
      if (specifier === 'react') {
        return {
          Component: class {},
          createContext: () => ({ Provider: () => null }),
          createElement: () => null,
          memo: (fn: unknown) => fn,
          useCallback: (fn: unknown) => fn,
          useContext: () => null,
          useDeferredValue: (val: unknown) => val,
          useEffect: () => undefined,
          useId: () => 'mock-id',
          useMemo: (fn: () => unknown) => fn(),
          useReducer: (_reducer: unknown, initial: unknown) => [initial, () => undefined],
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
    expect(requestedModules).toContain('@tanstack/react-virtual')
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
