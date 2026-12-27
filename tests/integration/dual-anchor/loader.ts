import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { z } from 'zod'
import { bootRealDshHost } from './runtime.ts'
import type { AnchorTarget, CheckRecord, LowerBoundTarget, RealCordisContext } from './types.ts'

interface LoadedClientRegistration {
  readonly id: string
  readonly factory: (req: (specifier: string) => unknown) => Record<string, unknown>
}

function loadClientApply(clientBundlePath: string): (ctx: unknown) => void {
  const bundleSource = readFileSync(clientBundlePath, 'utf8')
  const registrations: LoadedClientRegistration[] = []
  const mockWindow = {
    __ModuleLoader__: {
      load(entry: LoadedClientRegistration) {
        registrations.push(entry)
      },
    },
  }
  const mockDocument = {
    createElement: () => ({
      dataset: {} as Record<string, string>,
      textContent: '',
      remove() {},
    }),
    head: {
      appendChild(node: unknown) {
        return node
      },
    },
  }
  runInNewContext(bundleSource, { window: mockWindow, document: mockDocument })
  assert.equal(registrations.length, 1)
  const [registered] = registrations
  assert(registered && registered.id === 'dsh-swarmbeat')
  const exportsObject = registered.factory((specifier) => {
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') {
      return {
        JsonTree: () => null,
        MarkdownText: { $$typeof: Symbol.for('react.memo'), type: () => null },
      }
    }
    if (specifier === 'zod') {
      return { z }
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
        useId: () => 'loader-id',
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
  assert.equal(typeof exportsObject['apply'], 'function')
  return exportsObject['apply'] as (ctx: unknown) => void
}

function probeClient(
  applyClient: (ctx: unknown) => void,
  runtimeVersion: string | undefined,
): boolean {
  const cleanups: Array<() => void> = []
  const registeredSlots: string[] = []
  const injectedDeps: string[][] = []
  const modules =
    runtimeVersion === undefined
      ? { version: 'client', manifest: { rev: '1', modules: [], plugins: [] } }
      : {
          version: 'client',
          manifest: { rev: '1', release: { version: runtimeVersion }, modules: [], plugins: [] },
        }
  const mockCtx = {
    modules,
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
  }
  try {
    applyClient(mockCtx)
    return registeredSlots.length > 0 && injectedDeps.length > 0
  } finally {
    for (const cleanup of cleanups) cleanup()
  }
}

async function probeVersionAdmission(options: {
  readonly ContextCtor: new () => RealCordisContext
  readonly hostPlugin: Record<string, unknown>
  readonly stageRoot: string
  readonly label: string
  readonly profileRuntimeVersion?: string
  readonly registryVersions?: readonly (string | undefined)[]
}): Promise<{ readonly active: boolean; readonly line: string | null }> {
  const ctx = new options.ContextCtor()
  if (ctx.logger && typeof ctx.logger.warn === 'function') {
    ctx.logger.warn = () => undefined
  }
  const homeDir = join(options.stageRoot, `home-${options.label}`)
  const dataDir = join(options.stageRoot, `data-${options.label}`)
  mkdirSync(homeDir, { recursive: true })
  ctx.provide('profileContext', {
    home: homeDir,
    ...(options.profileRuntimeVersion !== undefined
      ? { runtimeVersion: options.profileRuntimeVersion }
      : {}),
  })
  if (options.registryVersions !== undefined) {
    ctx.provide('pluginPackages', {
      resolution: {
        entries: options.registryVersions.map((ver, idx) => ({
          name: '@deepseek-ai/dsh-app-boot',
          scope: 'installation',
          ...(ver !== undefined ? { version: ver } : {}),
          packageDir: join(homeDir, `boot-${String(idx)}`),
          declarer: '@deepseek-ai/dsh',
        })),
      },
    })
  }
  try {
    await ctx.plugin(options.hostPlugin, { enabled: true, dataDir })
    const swarm = ctx.get('agySwarm')
    const runtime = ctx.get('agySwarmRuntime') as
      { readonly provider?: { readonly line?: unknown } } | undefined
    if (swarm === undefined) {
      assert.equal(ctx.get('agySwarmIo'), undefined)
      assert.equal(ctx.get('agySwarmMigration'), undefined)
      assert.equal(runtime, undefined)
      return { active: false, line: null }
    }
    const line = typeof runtime?.provider?.line === 'string' ? runtime.provider.line : null
    assert(line === '0.3' || line === '0.4')
    return { active: true, line }
  } finally {
    await ctx.fiber.dispose()
  }
}

export async function runLoaderAndAdmissionSuite(options: {
  readonly archivePath: string
  readonly lowerBound: LowerBoundTarget
  readonly anchors: readonly AnchorTarget[]
}): Promise<readonly CheckRecord[]> {
  const checks: CheckRecord[] = []
  const archive = resolve(options.archivePath)
  const manifest = z
    .looseObject({
      name: z.literal('dsh-swarmbeat'),
      version: z.string(),
      engines: z.object({ dsh: z.string() }),
    })
    .parse(
      JSON.parse(
        execFileSync('tar', ['-xOzf', archive, 'package/package.json'], { encoding: 'utf8' }),
      ),
    )

  const lbStage = mkdtempSync(join(tmpdir(), 'swarmbeat-lb-031-'))
  try {
    const lbBootPath = resolve(
      options.lowerBound.modulesDir,
      '@deepseek-ai/dsh-app-boot/lib/index.js',
    )
    const lbBoot = (await import(pathToFileURL(lbBootPath).href)) as {
      readonly evaluatePluginCompatibility: (
        pkg: unknown,
        exemptions?: unknown,
        version?: string,
      ) => unknown
      readonly getDshRuntimeVersion: () => string
    }
    const lbVersion = lbBoot.getDshRuntimeVersion()
    assert.equal(lbVersion, options.lowerBound.version)
    assert.equal(lbBoot.evaluatePluginCompatibility(manifest), undefined)

    const pluginStage = join(lbStage, 'plugin')
    mkdirSync(pluginStage, { recursive: true })
    symlinkSync(
      resolve(options.lowerBound.modulesDir),
      join(lbStage, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    execFileSync('tar', ['-xzf', archive, '-C', pluginStage])
    const lbReq = createRequire(lbBootPath)
    const { Context: LbContext } = (await import(
      pathToFileURL(lbReq.resolve('@deepseek-ai/cordis')).href
    )) as { readonly Context: new () => RealCordisContext }
    const lbHostPlugin = (await import(
      `${pathToFileURL(join(pluginStage, 'package/lib/index.js')).href}?lb=1`
    )) as Record<string, unknown>
    const lbClientApply = loadClientApply(join(pluginStage, 'package/lib/client.js'))
    const lbHost = await probeVersionAdmission({
      ContextCtor: LbContext,
      hostPlugin: lbHostPlugin,
      stageRoot: lbStage,
      label: 'lower-bound-031',
      registryVersions: [lbVersion],
    })
    assert.equal(lbHost.active, true)
    assert.equal(lbHost.line, '0.3')
    assert.equal(probeClient(lbClientApply, lbVersion), true)
    checks.push({
      id: 'loader.lower-bound-0.3.0-rc.1',
      status: 'pass',
      detail: `Verified real ${lbVersion} (${options.lowerBound.revision}) admission and 0.3 provider activation`,
      evidence: { dsh: lbVersion, revision: options.lowerBound.revision, line: lbHost.line },
    })
  } finally {
    rmSync(lbStage, { recursive: true, force: true })
  }

  for (const anchor of options.anchors) {
    const stage = mkdtempSync(join(tmpdir(), `swarmbeat-loader-${anchor.key}-`))
    try {
      const bootPath = resolve(anchor.modulesDir, '@deepseek-ai/dsh-app-boot/lib/index.js')
      const bootMod = (await import(pathToFileURL(bootPath).href)) as {
        readonly evaluatePluginCompatibility: (
          pkg: unknown,
          exemptions?: unknown,
          version?: string,
        ) => unknown
        readonly getDshRuntimeVersion: () => string
      }
      assert.equal(bootMod.getDshRuntimeVersion(), anchor.version)
      assert.equal(bootMod.evaluatePluginCompatibility(manifest), undefined)
      for (const rejectedVer of ['0.2.2-rc.5', '0.5.0']) {
        const issue = bootMod.evaluatePluginCompatibility(manifest, {}, rejectedVer) as {
          readonly exempted?: unknown
          readonly runtimeVersion?: unknown
        }
        assert(
          issue !== undefined && issue.exempted === false && issue.runtimeVersion === rejectedVer,
        )
      }

      const pluginStage = join(stage, 'plugin')
      mkdirSync(pluginStage, { recursive: true })
      symlinkSync(
        resolve(anchor.modulesDir),
        join(stage, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir',
      )
      execFileSync('tar', ['-xzf', archive, '-C', pluginStage])
      const req = createRequire(bootPath)
      const { Context: AnchorContext } = (await import(
        pathToFileURL(req.resolve('@deepseek-ai/cordis')).href
      )) as { readonly Context: new () => RealCordisContext }
      const hostPlugin = (await import(
        `${pathToFileURL(join(pluginStage, 'package/lib/index.js')).href}?anchor=${anchor.key}`
      )) as Record<string, unknown>
      const clientApply = loadClientApply(join(pluginStage, 'package/lib/client.js'))

      const inactiveCases: readonly {
        readonly label: string
        readonly profileRuntimeVersion?: string
        readonly registryVersions?: readonly (string | undefined)[]
        readonly clientVersion?: string
      }[] = [
        { label: 'missing-version', registryVersions: [undefined] },
        { label: 'empty-registry', registryVersions: [] },
        {
          label: 'conflicting-profile-vs-registry',
          profileRuntimeVersion: '0.4.0-rc.1',
          registryVersions: ['0.3.0-rc.5'],
        },
        { label: 'conflicting-duplicate-registry', registryVersions: ['0.3.0-rc.5', '0.4.0-rc.1'] },
        {
          label: 'malformed-version',
          profileRuntimeVersion: 'not-semver',
          clientVersion: 'not-semver',
        },
        { label: 'rejected-0.2', profileRuntimeVersion: '0.2.2-rc.5', clientVersion: '0.2.2-rc.5' },
        { label: 'rejected-0.5', profileRuntimeVersion: '0.5.0', clientVersion: '0.5.0' },
        {
          label: 'inactive-0.4.0-rc.0',
          profileRuntimeVersion: '0.4.0-rc.0',
          clientVersion: '0.4.0-rc.0',
        },
        {
          label: 'inactive-0.4.1-rc.1',
          profileRuntimeVersion: '0.4.1-rc.1',
          clientVersion: '0.4.1-rc.1',
        },
        {
          label: 'inactive-0.4.0-rc.1.preview',
          profileRuntimeVersion: '0.4.0-rc.1.preview',
          clientVersion: '0.4.0-rc.1.preview',
        },
      ]
      for (const item of inactiveCases) {
        const hostRes = await probeVersionAdmission({
          ContextCtor: AnchorContext,
          hostPlugin,
          stageRoot: stage,
          label: item.label,
          ...(item.profileRuntimeVersion !== undefined
            ? { profileRuntimeVersion: item.profileRuntimeVersion }
            : {}),
          ...(item.registryVersions !== undefined
            ? { registryVersions: item.registryVersions }
            : {}),
        })
        assert.equal(hostRes.active, false, `Expected host inactive for ${item.label}`)
        assert.equal(
          probeClient(clientApply, item.clientVersion),
          false,
          `Expected client inactive for ${item.label}`,
        )
      }

      const stable04 = await probeVersionAdmission({
        ContextCtor: AnchorContext,
        hostPlugin,
        stageRoot: stage,
        label: 'stable-0.4.2',
        profileRuntimeVersion: '0.4.2',
      })
      assert.equal(stable04.active, true)
      assert.equal(stable04.line, '0.4')
      assert.equal(probeClient(clientApply, '0.4.2'), true)

      checks.push({
        id: `loader.${anchor.key}.admission-policy`,
        status: 'pass',
        detail: `Verified real ${anchor.version} admission, negative 0.2/0.5 rejection, missing/conflicting/malformed/installable-inactive gating, and stable 0.4.x selection`,
        evidence: {
          dsh: anchor.version,
          inactiveTested: inactiveCases.map((entry) => entry.label),
          stable04Line: stable04.line,
        },
      })

      const workDir = join(stage, 'reload-workspace')
      const dshHome = join(stage, 'reload-dsh-home')
      const sessionsDir = join(stage, 'reload-sessions')
      mkdirSync(workDir, { recursive: true })
      const host = await bootRealDshHost({
        modulesDir: anchor.modulesDir,
        archivePath: archive,
        line: anchor.line,
        runtimeVersion: anchor.version,
        baseDir: workDir,
        dshHome,
        sessionsDir,
        persistenceKind: 'jsonl',
        mountSwarm: false,
      })
      try {
        const mountOnce = async () => {
          const coreFiber = await host.ctx.plugin(host.hostModules.index, { enabled: true })
          const toolsFiber = await host.ctx.plugin(host.hostModules.tools)
          const commandsFiber = await host.ctx.plugin(host.hostModules.commands)
          return async () => {
            await commandsFiber.dispose()
            await toolsFiber.dispose()
            await coreFiber.dispose()
          }
        }
        const assertSingleLiveSet = () => {
          assert(host.swarm() !== undefined, 'Expected agySwarm active')
          const cmdList = host.commands.list?.().map((item) => item.name) ?? []
          assert.equal(cmdList.filter((name) => name === 'swarmit').length, 1)
          assert.equal(cmdList.filter((name) => name === 'beat').length, 0)
          assert(host.registeredRoutes.has('/api/agy-swarm/snapshot'))
          assert(host.registeredRoutes.has('/api/agy-swarm/turns'))
          assert(host.registeredRoutes.has('/api/agy-swarm/events'))
          const routeCount = host.registeredRoutes.size
          assert(routeCount >= 8, `Expected registered swarm routes, got ${String(routeCount)}`)
          return routeCount
        }
        const disposeFirst = await mountOnce()
        const initialRoutes = assertSingleLiveSet()
        await disposeFirst()
        assert.equal(host.swarm(), undefined, 'Expected agySwarm disposed on disable')
        assert.equal(host.registeredRoutes.size, 0, 'Expected HTTP routes cleared on disable')
        const cmdsAfterDisable = host.commands.list?.().map((item) => item.name) ?? []
        assert.equal(cmdsAfterDisable.filter((name) => name === 'swarmit').length, 0)

        const disposeSecond = await mountOnce()
        const routesAfterReenable = assertSingleLiveSet()
        assert.equal(routesAfterReenable, initialRoutes)
        await disposeSecond()
        assert.equal(host.registeredRoutes.size, 0)
      } finally {
        await host.dispose()
      }

      const restartedHost = await bootRealDshHost({
        modulesDir: anchor.modulesDir,
        archivePath: archive,
        line: anchor.line,
        runtimeVersion: anchor.version,
        baseDir: workDir,
        dshHome,
        sessionsDir,
        persistenceKind: 'jsonl',
      })
      try {
        assert(restartedHost.swarm() !== undefined)
        const cmdsRestarted = restartedHost.commands.list?.().map((item) => item.name) ?? []
        assert.equal(cmdsRestarted.filter((name) => name === 'swarmit').length, 1)
        assert.equal(cmdsRestarted.filter((name) => name === 'beat').length, 0)
        assert(restartedHost.registeredRoutes.has('/api/agy-swarm/snapshot'))
      } finally {
        await restartedHost.dispose()
      }

      checks.push({
        id: `loader.${anchor.key}.disable-reload-enable-restart`,
        status: 'pass',
        detail: `Verified disable, reload, enable, and restart cycles leave one live set on ${anchor.version}`,
        evidence: { dsh: anchor.version, line: anchor.line },
      })
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }

  return checks
}
