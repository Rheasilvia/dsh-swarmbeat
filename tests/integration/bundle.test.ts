import {
  cpSync,
  existsSync,
  globSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { brotliDecompressSync, gzipSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { PostRouteSchema } from '@shared'
import { transform } from 'lightningcss'
import { describe, expect, it, vi } from 'vitest'
import * as zod from 'zod'

interface LoadedModuleRegistration {
  readonly id: string
  readonly factory: (req: (specifier: string) => unknown) => Record<string, unknown>
  readonly meta?: () => {
    readonly stylesheets?: Record<string, { readonly text: () => string }>
  }
}

describe('built DSH bundles', () => {
  it('declares the SwarmBeat package, dual-line DSH manifest range, and its three Cordis entries', () => {
    const root = process.cwd()
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      readonly name: string
      readonly engines: { readonly node: string; readonly dsh: string }
      readonly dependencies?: Record<string, string>
      readonly peerDependencies: Record<string, string>
      readonly files: readonly string[]
      readonly dsh: {
        readonly bundle: { readonly patch: string }
        readonly client: { readonly platform: string }
      }
    }
    const expectedRange = '^0.3.0-rc.1 || ^0.4.0-rc.1'
    expect(manifest).toMatchObject({
      name: 'dsh-swarmbeat',
      engines: {
        node: '24.21.0 || ^24.22.3 || >=26.13.1',
        dsh: expectedRange,
      },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
    })
    const lockstepDependencies = Object.keys(manifest.dependencies ?? {}).filter((pkg) =>
      pkg.startsWith('@deepseek-ai/dsh'),
    )
    expect(lockstepDependencies).toEqual([])
    const dshPeers = Object.entries(manifest.peerDependencies).filter(([pkg]) =>
      pkg.startsWith('@deepseek-ai/dsh-'),
    )
    expect(dshPeers.length).toBeGreaterThanOrEqual(11)
    for (const [pkg, range] of dshPeers) {
      expect(range, pkg).toBe(expectedRange)
    }
    expect(manifest.files.filter((entry) => entry.startsWith('lib/')).sort()).toEqual([
      'lib/client.js',
      'lib/commands.js',
      'lib/index.js',
      'lib/prompts.br',
      'lib/providers/dsh-03.js',
      'lib/providers/dsh-04.js',
      'lib/providers/shared.js',
      'lib/tools.js',
      'lib/types/**/*.d.ts',
    ])
    const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
    const rows = [...patch.matchAll(/^\s*name: (\S+)$/gm)].map((row) => row[1])
    expect(rows).toEqual(['dsh-swarmbeat', 'dsh-swarmbeat/tools', 'dsh-swarmbeat/commands'])
  })

  it('emits window.__ModuleLoader__.load wrapper with compiled CSS Modules metadata and external platform modules', () => {
    const clientBundlePath = resolve(process.cwd(), 'lib/client.js')
    expect(existsSync(clientBundlePath)).toBe(true)

    const bundleSource = readFileSync(clientBundlePath, 'utf8')
    expect(bundleSource).toMatch(/__ModuleLoader__\.load\(\{id:[`'"]dsh-swarmbeat[`'"]/)
    expect(bundleSource).not.toContain('node:fs')
    expect(bundleSource).not.toContain('umzug')
    expect(bundleSource).not.toContain('node:child_process')
    expect(bundleSource).not.toContain('dsh-client-connection')
    expect(bundleSource).not.toContain('ZodObject')
    expect(bundleSource).not.toContain('@tanstack/virtual-core')
    expect(bundleSource).not.toContain('SWARM_SCENARIO_FIXTURES')
    expect(bundleSource).not.toContain('playground.overviewSampleError')
    expect(bundleSource).not.toContain('SwarmBeat UI Playground')
    expect(bundleSource).not.toContain('axe-core')
    expect(bundleSource).not.toContain('dangerouslySetInnerHTML')
    expect(bundleSource).not.toContain('/* @__PURE__ */')
    expect(bundleSource).toContain('swarmbeat-bee-')
    for (const title of [
      'Worker Bee',
      'Coordinator Bee',
      'Verifier Bee',
      'Monitor Bee',
      'Narrator Bee',
    ]) {
      expect(bundleSource).toContain(title)
    }

    const registrations: LoadedModuleRegistration[] = []
    const requestedModules: string[] = []

    const mockWindow = {
      __ModuleLoader__: {
        load(entry: LoadedModuleRegistration) {
          registrations.push(entry)
        },
      },
    }

    const appendedStyles: Array<{
      readonly dataset: Record<string, string>
      textContent: string
      removed: boolean
    }> = []
    const mockDocument = {
      createElement: () => ({
        dataset: {} as Record<string, string>,
        textContent: '',
        removed: false,
        remove() {
          this.removed = true
        },
      }),
      head: {
        appendChild(node: {
          readonly dataset: Record<string, string>
          textContent: string
          removed: boolean
        }) {
          appendedStyles.push(node)
          return node
        },
      },
    }

    runInNewContext(bundleSource, { window: mockWindow, document: mockDocument })

    expect(registrations.map((entry) => entry.id)).toEqual(['dsh-swarmbeat'])
    const [registered] = registrations
    if (registered === undefined) {
      throw new Error('Expected bundle to invoke window.__ModuleLoader__.load')
    }

    const exportsObject = registered.factory((specifier) => {
      requestedModules.push(specifier)
      if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') {
        return {
          JsonTree: () => null,
          MarkdownText: { $$typeof: Symbol.for('react.memo'), type: () => null },
        }
      }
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
          useLayoutEffect: () => undefined,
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
    expect(requestedModules).toContain('@deepseek-ai/dsh-client-ui-primitives/client')
    expect(Object.keys(exportsObject).sort()).toEqual(['apply', 'inject'])
    expect(exportsObject['inject']).toEqual(['slots', 'locale'])
    expect(typeof exportsObject['apply']).toBe('function')

    const metadata = registered.meta?.()
    expect(metadata?.stylesheets).toBeDefined()
    const stylesheetKeys = Object.keys(metadata?.stylesheets ?? {})
    expect(stylesheetKeys[0]).toBe('src/client/components/tokens.module.css')
    expect(stylesheetKeys[1]).toBe('src/client/components/primitives.module.css')

    const seenExportedClasses = new Map<string, string>()
    const cssFiles: string[] = []
    const collectCssModules = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name)
        if (entry.isDirectory()) {
          collectCssModules(fullPath)
          continue
        }
        if (entry.isFile() && entry.name.endsWith('.module.css')) {
          cssFiles.push(fullPath)
        }
      }
    }
    collectCssModules(resolve(process.cwd(), 'src/client'))
    expect(cssFiles.length).toBeGreaterThanOrEqual(20)

    const rootDir = process.cwd()
    for (const fullPath of cssFiles.sort()) {
      const relPath = fullPath.slice(rootDir.length + 1).replaceAll('\\', '/')
      const compiled = transform({
        filename: relPath,
        code: readFileSync(fullPath),
        cssModules: { pattern: '[hash]_[local]' },
        minify: true,
      })
      const compiledText = compiled.code.toString()
      const shippedText = metadata?.stylesheets?.[relPath]?.text()
      if (shippedText !== undefined) {
        expect(shippedText, relPath).toBe(compiledText)
      }
      const exportedNames = Object.values(compiled.exports ?? {}).map((item) => item.name)
      expect(new Set(exportedNames).size, `${relPath} duplicate local exports`).toBe(
        exportedNames.length,
      )
      if (relPath === 'src/client/components/primitives.module.css') {
        expect(exportedNames.length).toBeGreaterThan(10)
      }
      for (const exportedName of exportedNames) {
        expect(exportedName.length, `${relPath} empty export`).toBeGreaterThan(0)
        expect(
          compiledText.includes(`.${exportedName}`) ||
            compiledText.includes(`@keyframes ${exportedName}`),
          `${relPath} missing ${exportedName}`,
        ).toBe(true)
        const prevOwner = seenExportedClasses.get(exportedName)
        expect(prevOwner, `${exportedName} collided with ${prevOwner}`).toBeUndefined()
        seenExportedClasses.set(exportedName, relPath)
      }
    }

    const iconPath = 'src/client/components/SwarmIcons.module.css'
    expect(metadata?.stylesheets?.[iconPath]).toBeDefined()
    expect(metadata?.stylesheets?.['src/client/components/MemberAvatar.module.css']).toBeDefined()
    const cssEntries = Object.values(metadata?.stylesheets ?? {})
    expect(cssEntries.length).toBeGreaterThan(0)
    const firstCss = cssEntries[0]?.text() ?? ''
    expect(firstCss.length).toBeGreaterThan(0)
    expect(firstCss).not.toContain('/*')
    const styles = Object.values(metadata?.stylesheets ?? {})
      .map((sheet) => sheet.text())
      .join('')
    expect(styles.includes('var(--swarm-glyph)')).toBe(true)

    const cleanups: Array<() => void> = []
    const injectedDeps: string[][] = []
    const registeredSlots: string[] = []
    const applyFn = exportsObject['apply'] as (ctx: unknown) => void
    const createClientMockCtx = (modules?: unknown) => ({
      ...(modules !== undefined ? { modules } : {}),
      get: (key: string) => (key === 'modules' ? modules : undefined),
      effect(fn: () => (() => void) | void) {
        const dispose = fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      locale: {
        register: () => () => undefined,
        bind: () => (key: string) => key,
      },
      slots: {
        inject: (_name: string, fn: () => () => void) => fn(),
        register: (descriptor: { readonly name: string }) => {
          registeredSlots.push(descriptor.name)
          return () => undefined
        },
      },
      inject(deps: readonly string[], _fn: (scope: unknown) => void) {
        injectedDeps.push([...deps])
        return () => undefined
      },
    })
    applyFn(
      createClientMockCtx({
        version: 'client',
        manifest: { rev: '1', release: { version: '0.3.0-rc.5' }, modules: [], plugins: [] },
      }),
    )
    expect(registeredSlots.length).toBeGreaterThan(0)
    expect(injectedDeps.length).toBeGreaterThan(0)
    expect(injectedDeps.flat()).not.toContain('modules')
    expect(appendedStyles).toHaveLength(0)
    for (const cleanup of cleanups.splice(0)) cleanup()

    registeredSlots.length = 0
    injectedDeps.length = 0
    applyFn(
      createClientMockCtx({
        version: 'client',
        manifest: { rev: '1', release: { version: '0.4.1-rc.1' }, modules: [], plugins: [] },
      }),
    )
    applyFn(createClientMockCtx())
    expect(registeredSlots).toEqual([])
    expect(injectedDeps).toEqual([])
  })

  it('builds non-empty host ESM bundles for index, lazy providers, tools, and commands', () => {
    expect(readdirSync(resolve(process.cwd(), 'lib')).sort()).toEqual([
      'client.js',
      'commands.js',
      'index.js',
      'prompts.br',
      'providers',
      'tools.js',
      'types',
    ])
    expect(readdirSync(resolve(process.cwd(), 'lib/providers')).sort()).toEqual([
      'dsh-03.js',
      'dsh-04.js',
      'shared.js',
    ])
    const commandsSource = readFileSync(resolve(process.cwd(), 'lib/commands.js'), 'utf8')
    expect(commandsSource).not.toContain('SwarmOverviewViewSchema')
    expect(commandsSource).not.toContain('as_of_seq')

    const indexSource = readFileSync(resolve(process.cwd(), 'lib/index.js'), 'utf8')
    const dsh03Source = readFileSync(resolve(process.cwd(), 'lib/providers/dsh-03.js'), 'utf8')
    const dsh04Source = readFileSync(resolve(process.cwd(), 'lib/providers/dsh-04.js'), 'utf8')
    const sharedProviderSource = readFileSync(
      resolve(process.cwd(), 'lib/providers/shared.js'),
      'utf8',
    )
    expect(indexSource).toMatch(/import\(["'`]\.\/providers\/dsh-03\.js["'`]\)/)
    expect(indexSource).toMatch(/import\(["'`]\.\/providers\/dsh-04\.js["'`]\)/)
    expect(/import\(["'`]umzug["'`]\)/.test(indexSource)).toBe(true)
    expect(indexSource).not.toContain('agent/request-error')
    expect(indexSource).not.toContain('agent/request-finish')
    expect(indexSource).not.toContain('execHostPolicy')
    expect(dsh03Source).toContain('agent/request-error')
    expect(dsh03Source).not.toContain('agent/request-finish')
    expect(dsh03Source).not.toContain('execHostPolicy')
    expect(dsh03Source).not.toContain('createFromData')
    expect(dsh04Source).toContain('agent/request-finish')
    expect(dsh04Source).toContain('execHostPolicy')
    expect(dsh04Source).toContain('createFromData')
    expect(dsh04Source).not.toContain('agent/request-error')
    expect(sharedProviderSource).not.toContain('agent/request-error')
    expect(sharedProviderSource).not.toContain('agent/request-finish')
    expect(sharedProviderSource).not.toContain('execHostPolicy')

    for (const rel of [
      'lib/index.js',
      'lib/providers/dsh-03.js',
      'lib/providers/dsh-04.js',
      'lib/providers/shared.js',
      'lib/tools.js',
      'lib/commands.js',
    ]) {
      const fullPath = resolve(process.cwd(), rel)
      expect(existsSync(fullPath)).toBe(true)
      expect(statSync(fullPath).size).toBeGreaterThan(50)
    }
  })

  it('lazily loads only the selected built provider chunk and never falls back after load failure', async () => {
    const stageRoot = mkdtempSync(join(tmpdir(), 'swarmbeat-bundle-lazy-'))
    try {
      const stageLib = join(stageRoot, 'lib')
      cpSync(resolve(process.cwd(), 'lib'), stageLib, { recursive: true })
      const loadedLines: string[] = []
      const markerKey = '__SWARMBEAT_BUNDLE_PROVIDER_PROBE__'
      const globalRecord = globalThis as Record<string, unknown>
      globalRecord[markerKey] = (line: string) => {
        loadedLines.push(line)
      }
      const probe03Src = readFileSync(join(stageLib, 'providers/dsh-03.js'), 'utf8')
      const probe04Src = readFileSync(join(stageLib, 'providers/dsh-04.js'), 'utf8')
      writeFileSync(
        join(stageLib, 'providers/dsh-03.js'),
        `globalThis[${JSON.stringify(markerKey)}]('0.3');\n${probe03Src}`,
        'utf8',
      )
      writeFileSync(
        join(stageLib, 'providers/dsh-04.js'),
        `globalThis[${JSON.stringify(markerKey)}]('0.4');\n${probe04Src}`,
        'utf8',
      )

      try {
        const loaded = (await import(
          `${pathToFileURL(join(stageLib, 'index.js')).href}?case=initial`
        )) as {
          readonly apply: (ctx: Context, config: unknown) => Promise<void>
        }
        expect(loadedLines).toEqual([])

        const unsupportedCtx = new Context()
        vi.spyOn(unsupportedCtx.logger, 'warn').mockImplementation(() => undefined)
        unsupportedCtx.provide('profileContext', { home: stageRoot, runtimeVersion: '0.4.1-rc.1' })
        await unsupportedCtx.plugin(loaded, { enabled: true, dataDir: join(stageRoot, 'd0') })
        expect(unsupportedCtx.get('agySwarm') === undefined).toBe(true)
        expect(unsupportedCtx.get('agySwarmMigration') === undefined).toBe(true)
        expect(loadedLines).toEqual([])
        await unsupportedCtx.fiber.dispose()

        const ctx04 = new Context()
        ctx04.provide('profileContext', { home: stageRoot, runtimeVersion: '0.4.0-rc.1' })
        await ctx04.plugin(loaded, { enabled: true, dataDir: join(stageRoot, 'd4') })
        expect(ctx04.get('agySwarm') !== undefined).toBe(true)
        expect(ctx04.get('agySwarmMigration') !== undefined).toBe(true)
        const runtime04 = ctx04.get('agySwarmRuntime') as
          { readonly provider: { readonly line: string } } | undefined
        expect(runtime04?.provider.line).toBe('0.4')
        expect(loadedLines).toEqual(['0.4'])
        await ctx04.fiber.dispose()

        const stageFail04 = join(stageRoot, 'lib-fail-04')
        cpSync(resolve(process.cwd(), 'lib'), stageFail04, { recursive: true })
        loadedLines.length = 0
        writeFileSync(
          join(stageFail04, 'providers/dsh-04.js'),
          `globalThis[${JSON.stringify(markerKey)}]('0.4-fail'); throw new Error('simulated 0.4 load failure');`,
          'utf8',
        )
        writeFileSync(
          join(stageFail04, 'providers/dsh-03.js'),
          `globalThis[${JSON.stringify(markerKey)}]('0.3-unexpected'); export const createProviderPlugin = () => () => {};`,
          'utf8',
        )
        const loadedFail04 = (await import(
          `${pathToFileURL(join(stageFail04, 'index.js')).href}?case=fail04`
        )) as {
          readonly apply: (ctx: Context, config: unknown) => Promise<void>
        }
        const fail04Ctx = new Context()
        const warnings04: string[] = []
        vi.spyOn(fail04Ctx.logger, 'warn').mockImplementation((message: unknown) => {
          warnings04.push(String(message))
        })
        fail04Ctx.provide('profileContext', { home: stageRoot, runtimeVersion: '0.4.0-rc.1' })
        await fail04Ctx.plugin(loadedFail04, { enabled: true, dataDir: join(stageRoot, 'df4') })
        expect(fail04Ctx.get('agySwarm') === undefined).toBe(true)
        expect(fail04Ctx.get('agySwarmIo') === undefined).toBe(true)
        expect(fail04Ctx.get('agySwarmMigration') === undefined).toBe(true)
        expect(fail04Ctx.get('agySwarmRuntime') === undefined).toBe(true)
        expect(loadedLines).toEqual(['0.4-fail'])
        expect(warnings04.some((msg) => msg.includes('simulated 0.4 load failure'))).toBe(true)
        await fail04Ctx.fiber.dispose()

        loadedLines.length = 0
        const ctx03 = new Context()
        ctx03.provide('profileContext', { home: stageRoot })
        ctx03.provide('pluginPackages', {
          resolution: {
            entries: [
              {
                name: '@deepseek-ai/dsh-app-boot',
                scope: 'installation',
                version: '0.3.0-rc.5',
                packageDir: '/fake',
                declarer: '@deepseek-ai/dsh',
              },
            ],
          },
        })
        await ctx03.plugin(loaded, { enabled: true, dataDir: join(stageRoot, 'd3') })
        expect(ctx03.get('agySwarm') !== undefined).toBe(true)
        expect(ctx03.get('agySwarmMigration') !== undefined).toBe(true)
        expect(loadedLines).toEqual(['0.3'])
        await ctx03.fiber.dispose()

        const stageFail03 = join(stageRoot, 'lib-fail-03')
        cpSync(resolve(process.cwd(), 'lib'), stageFail03, { recursive: true })
        loadedLines.length = 0
        writeFileSync(
          join(stageFail03, 'providers/dsh-03.js'),
          `globalThis[${JSON.stringify(markerKey)}]('0.3-fail'); throw new Error('simulated 0.3 load failure');`,
          'utf8',
        )
        writeFileSync(
          join(stageFail03, 'providers/dsh-04.js'),
          `globalThis[${JSON.stringify(markerKey)}]('0.4-unexpected'); export const createProviderPlugin = () => () => {};`,
          'utf8',
        )
        const loadedFail03 = (await import(
          `${pathToFileURL(join(stageFail03, 'index.js')).href}?case=fail03`
        )) as {
          readonly apply: (ctx: Context, config: unknown) => Promise<void>
        }
        const fail03Ctx = new Context()
        const warnings: string[] = []
        vi.spyOn(fail03Ctx.logger, 'warn').mockImplementation((message: unknown) => {
          warnings.push(String(message))
        })
        fail03Ctx.provide('profileContext', { home: stageRoot })
        fail03Ctx.provide('pluginPackages', {
          resolution: {
            entries: [
              {
                name: '@deepseek-ai/dsh-app-boot',
                scope: 'installation',
                version: '0.3.0-rc.5',
                packageDir: '/fake',
                declarer: '@deepseek-ai/dsh',
              },
            ],
          },
        })
        await fail03Ctx.plugin(loadedFail03, { enabled: true, dataDir: join(stageRoot, 'df') })
        expect(fail03Ctx.get('agySwarm') === undefined).toBe(true)
        expect(fail03Ctx.get('agySwarmIo') === undefined).toBe(true)
        expect(fail03Ctx.get('agySwarmRuntime') === undefined).toBe(true)
        expect(loadedLines).toEqual(['0.3-fail'])
        expect(warnings.some((msg) => msg.includes('simulated 0.3 load failure'))).toBe(true)
        await fail03Ctx.fiber.dispose()
      } finally {
        delete globalRecord[markerKey]
      }
    } finally {
      rmSync(stageRoot, { recursive: true, force: true })
    }
  })

  it('preserves every prompt, skill, and JSON tool schema in the production host', async () => {
    const files = ['src/host/agent/**/*.md', 'src/host/agent/**/*.json']
      .flatMap((pattern) => globSync(pattern))
      .map((file) => file.replaceAll('\\', '/'))
      .sort()
    const expected = files.map((file) => {
      const text = readFileSync(file, 'utf8')
      return file.endsWith('.json') ? (JSON.parse(text) as unknown) : text
    })
    const compressed = readFileSync('lib/prompts.br')
    expect(compressed.length).toBeLessThanOrEqual(7_000)
    expect(brotliDecompressSync(compressed).toString('utf8')).toBe(JSON.stringify(expected))
    const hostBundle = readFileSync('lib/index.js', 'utf8')
    expect(hostBundle).toContain('./prompts.br')
    const loaded = (await import(pathToFileURL(resolve(process.cwd(), 'lib/index.js')).href)) as {
      readonly name?: unknown
      readonly apply?: unknown
      readonly Config?: unknown
    }
    expect(loaded.name).toBe('swarmbeat')
    expect(typeof loaded.apply).toBe('function')
    expect(typeof loaded.Config).toBe('function')
  })

  it('keeps built bundle raw and gzip sizes within budgets', () => {
    const budgets: ReadonlyArray<{
      readonly path: string
      readonly maxRawBytes: number
      readonly maxGzipBytes: number
    }> = [
      { path: 'lib/index.js', maxRawBytes: 435_000, maxGzipBytes: 136_000 },
      { path: 'lib/providers/dsh-03.js', maxRawBytes: 16_000, maxGzipBytes: 6_000 },
      { path: 'lib/providers/dsh-04.js', maxRawBytes: 22_000, maxGzipBytes: 7_000 },
      { path: 'lib/providers/shared.js', maxRawBytes: 12_000, maxGzipBytes: 4_000 },
      { path: 'lib/client.js', maxRawBytes: 532_000, maxGzipBytes: 151_000 },
      { path: 'lib/commands.js', maxRawBytes: 2_000, maxGzipBytes: 1_000 },
      { path: 'lib/tools.js', maxRawBytes: 256, maxGzipBytes: 256 },
    ]
    for (const budget of budgets) {
      const content = readFileSync(resolve(process.cwd(), budget.path))
      const gzipped = gzipSync(content, { level: 9 })
      expect(content.length, `${budget.path} raw bytes`).toBeLessThanOrEqual(budget.maxRawBytes)
      expect(gzipped.length, `${budget.path} gzip bytes`).toBeLessThanOrEqual(budget.maxGzipBytes)
    }
  })

  it('places comment-free plugin icon under assets/icon.svg without root icon.svg', () => {
    const rootIconPath = resolve(process.cwd(), 'icon.svg')
    const assetsIconPath = resolve(process.cwd(), 'assets/icon.svg')
    expect(existsSync(rootIconPath)).toBe(false)
    expect(existsSync(assetsIconPath)).toBe(true)
    const svgContent = readFileSync(assetsIconPath, 'utf8')
    expect(svgContent.length).toBeGreaterThan(0)
    expect(svgContent).not.toContain('<!--')
  })

  it('keeps five standalone comment-free role avatar SVGs without expanding published files', () => {
    const manifest: { readonly files: readonly string[] } = JSON.parse(
      readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'),
    ) as { readonly files: readonly string[] }
    expect(manifest.files.filter((entry) => entry.endsWith('.svg'))).toEqual(['assets/icon.svg'])

    for (const role of ['worker', 'coordinator', 'verifier', 'monitor', 'narrator']) {
      const svgPath = resolve(process.cwd(), `src/client/components/icons/bee-${role}.svg`)
      expect(existsSync(svgPath)).toBe(true)
      const content = readFileSync(svgPath, 'utf8')
      expect(content).not.toContain('<!--')
      expect(content).toContain('<style>:root{color-scheme:light dark}</style>')
      expect(content).toContain('viewBox="0 0 100 100"')
      expect(content).toContain('cx="74" cy="74" r="18"')
      expect(content).toContain('paint-order="stroke"')
    }
  })

  it('keeps the published route enums in the same order as their wire schemas', () => {
    const declarations = readFileSync(resolve('lib/types/index.d.ts'), 'utf8')
    const route = declarations.match(/declare const PostRouteSchema:[\s\S]*?type PostRoute =/)?.[0]
    const { authority, suppressed } = PostRouteSchema.unwrap()
      .shape.targets.unwrap()
      .element.unwrap().shape
    for (const schema of [authority, suppressed.unwrap()]) {
      const members = schema.options.map((name) => `${name}: "${name}";`).join(' ')
      expect.soft(route?.replace(/\s+/g, ' ')).toContain(`z.ZodEnum<{ ${members} }>`)
    }
  })

  it('emits bundled declaration entrypoints under lib/types without unresolved @ aliases', () => {
    const typesDir = resolve(process.cwd(), 'lib/types')
    for (const entry of ['index', 'tools', 'commands', 'client/index']) {
      const dtsPath = join(typesDir, `${entry}.d.ts`)
      const mapPath = join(typesDir, `${entry}.d.ts.map`)
      expect(existsSync(dtsPath)).toBe(true)
      expect(statSync(dtsPath).size).toBeGreaterThan(0)
      expect(existsSync(mapPath)).toBe(false)
    }

    const dtsFiles: string[] = []
    const collectDtsFiles = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name)
        if (entry.isDirectory()) {
          collectDtsFiles(fullPath)
          continue
        }
        if (
          entry.isFile() &&
          (entry.name.endsWith('.d.ts') ||
            entry.name.endsWith('.d.mts') ||
            entry.name.endsWith('.d.cts'))
        ) {
          dtsFiles.push(fullPath)
        }
      }
    }
    collectDtsFiles(typesDir)
    expect(dtsFiles.length).toBeGreaterThanOrEqual(4)

    const forbiddenAliasTokens = [
      "'@shared",
      '"@shared',
      "'@host",
      '"@host',
      "'@client",
      '"@client',
      "'@fixtures",
      '"@fixtures',
      "'@playground",
      '"@playground',
      "'@scripts",
      '"@scripts',
      "'@dsh04-provider",
      '"@dsh04-provider',
    ]
    const forbiddenCrossLinePackages = [
      '@deepseek-ai/dsh-session-data',
      '@deepseek-ai/dsh-exec-host-policy',
      '@deepseek-ai/dsh-sandbox-policy',
      '@deepseek-ai/dsh-session-environment',
    ]
    for (const filePath of dtsFiles) {
      const content = readFileSync(filePath, 'utf8')
      for (const token of forbiddenAliasTokens) {
        expect(content, `${filePath} should not contain ${token}`).not.toContain(token)
      }
      for (const pkg of forbiddenCrossLinePackages) {
        expect(content, `${filePath} should not import ${pkg}`).not.toContain(pkg)
      }
      expect(content, `${filePath} should not expose private provider modules`).not.toMatch(
        /\b(?:dsh-03|dsh-04|Dsh03RuntimeProviderService|Dsh04RuntimeProviderService)\b/,
      )
    }
    for (const rel of [
      'lib/index.js',
      'lib/providers/dsh-03.js',
      'lib/providers/shared.js',
      'lib/tools.js',
      'lib/commands.js',
    ]) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8')
      for (const pkg of forbiddenCrossLinePackages) {
        expect(content, `${rel} should not reference ${pkg}`).not.toContain(pkg)
      }
    }
  })

  it('imports only 0.3.x-supported named exports from @deepseek-ai/dsh-session and @deepseek-ai/dsh-session-store in built bundles', () => {
    const allowedSessionImports = new Set([
      'KNOWN_SESSION_EVENT_TYPES',
      'SESSION_FORMAT_VERSION',
      'SessionLogOffset',
      'SessionSeq',
      'TOOL_NOT_STARTED',
      'TOOL_OUTCOME_UNKNOWN',
      'ToolCallRecovery',
      'buildSessionHeader',
      'checkSessionLog',
      'deriveEventMessage',
      'foldSurface',
    ])
    const allowedSessionStoreImports = new Set([
      'foldSurface',
      'pluginRecordOf',
      'validateSessionLog',
    ])
    const commandsSource = readFileSync(resolve(process.cwd(), 'lib/commands.js'), 'utf8')
    expect(commandsSource).not.toContain('SwarmOverviewViewSchema')
    expect(commandsSource).not.toContain('as_of_seq')

    const parseSpecifiers = (block: string) =>
      block
        .split(',')
        .map(
          (token) =>
            token
              .trim()
              .split(/\s+as\s+/u)[0]
              ?.trim() ?? '',
        )
        .filter((token) => token.length > 0)

    for (const rel of [
      'lib/index.js',
      'lib/providers/dsh-03.js',
      'lib/providers/dsh-04.js',
      'lib/providers/shared.js',
      'lib/tools.js',
      'lib/commands.js',
    ]) {
      const source = readFileSync(resolve(process.cwd(), rel), 'utf8')
      expect(source, `${rel} must never reference appendPluginRecord`).not.toContain(
        'appendPluginRecord',
      )
      const sessionMatches = [
        ...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']@deepseek-ai\/dsh-session["'];?/g),
      ]
      const storeMatches = [
        ...source.matchAll(
          /import\s*\{([^}]+)\}\s*from\s*["']@deepseek-ai\/dsh-session-store["'];?/g,
        ),
      ]
      if (rel === 'lib/index.js') {
        expect(sessionMatches.length).toBeGreaterThan(0)
        expect(storeMatches.length).toBeGreaterThan(0)
      }
      for (const match of sessionMatches) {
        for (const specifier of parseSpecifiers(match[1] ?? '')) {
          expect(allowedSessionImports.has(specifier), `${rel} dsh-session: ${specifier}`).toBe(
            true,
          )
        }
      }
      for (const match of storeMatches) {
        for (const specifier of parseSpecifiers(match[1] ?? '')) {
          expect(
            allowedSessionStoreImports.has(specifier),
            `${rel} dsh-session-store: ${specifier}`,
          ).toBe(true)
        }
      }
    }
  })
})
