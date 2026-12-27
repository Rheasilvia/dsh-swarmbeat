import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { z } from 'zod'

interface LoadedClientRegistration {
  readonly id: string
  readonly factory: (req: (specifier: string) => unknown) => Record<string, unknown>
}

interface HostPluginModule {
  readonly apply: (ctx: unknown, config: unknown) => Promise<void>
}

interface CordisContextLike {
  readonly logger?: { warn?: (...args: unknown[]) => void }
  readonly fiber: { dispose(): Promise<void> }
  provide(name: string, value: unknown): void
  get(name: string): unknown
  plugin(plugin: unknown, config?: unknown): Promise<unknown>
}

interface SemverLike {
  readonly satisfies: (
    version: string,
    range: string,
    options?: { readonly includePrerelease?: boolean },
  ) => boolean
}

const DEFAULT_RUNTIME_INACTIVE_VERSIONS = ['0.4.1-rc.1', '0.4.0-rc.1.preview'] as const

function parseCliArgs(argv: readonly string[]): {
  readonly archive: string
  readonly rejectedVersions: readonly string[]
  readonly runtimeInactiveVersions: readonly string[]
  readonly hosts: readonly string[]
} {
  let runtimeInactiveCsv: string | undefined
  const positional: string[] = []
  for (const arg of argv) {
    if (arg.startsWith('--runtime-inactive=')) {
      runtimeInactiveCsv = arg.slice('--runtime-inactive='.length)
    } else {
      positional.push(arg)
    }
  }
  const [archive, rejectedArg, ...hosts] = positional
  const rejectedVersions = (rejectedArg ?? '')
    .split(',')
    .map((version) => version.trim())
    .filter(Boolean)
  const runtimeInactiveVersions =
    runtimeInactiveCsv !== undefined
      ? runtimeInactiveCsv
          .split(',')
          .map((version) => version.trim())
          .filter(Boolean)
      : [...DEFAULT_RUNTIME_INACTIVE_VERSIONS]
  assert(
    archive &&
      rejectedVersions.length >= 1 &&
      runtimeInactiveVersions.length >= 1 &&
      hosts.length >= 1,
    'Expected archive, comma-separated unsupported versions, and at least one CLI node_modules directory',
  )
  return {
    archive: resolve(archive),
    rejectedVersions,
    runtimeInactiveVersions,
    hosts: hosts.map((host) => resolve(host)),
  }
}

function loadClientApplyFromBundle(clientBundlePath: string): (ctx: unknown) => void {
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
  assert.equal(registrations.length, 1, 'Expected client bundle to register once')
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
        useId: () => 'compat-id',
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

function probeClientActivation(
  applyClient: (ctx: unknown) => void,
  runtimeVersion: string,
): boolean {
  const cleanups: Array<() => void> = []
  const registeredSlots: string[] = []
  const injectedDeps: string[][] = []
  const modules = {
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

async function probeHostActivation(options: {
  readonly ContextCtor: new () => CordisContextLike
  readonly hostPlugin: HostPluginModule
  readonly stageRoot: string
  readonly label: string
  readonly runtimeVersion: string
  readonly useLegacyResolution: boolean
}): Promise<{ readonly active: boolean; readonly line: string | null }> {
  const ctx = new options.ContextCtor()
  if (ctx.logger && typeof ctx.logger.warn === 'function') {
    ctx.logger.warn = () => undefined
  }
  const homeDir = join(options.stageRoot, `home-${options.label}`)
  const dataDir = join(options.stageRoot, `data-${options.label}`)
  mkdirSync(homeDir, { recursive: true })
  if (options.useLegacyResolution) {
    ctx.provide('profileContext', { home: homeDir })
    ctx.provide('pluginPackages', {
      resolution: {
        entries: [
          {
            name: '@deepseek-ai/dsh-app-boot',
            scope: 'installation',
            version: options.runtimeVersion,
            packageDir: homeDir,
            declarer: '@deepseek-ai/dsh',
          },
        ],
      },
    })
  } else {
    ctx.provide('profileContext', { home: homeDir, runtimeVersion: options.runtimeVersion })
  }
  try {
    await ctx.plugin(options.hostPlugin, { enabled: true, dataDir })
    const swarm = ctx.get('agySwarm')
    const io = ctx.get('agySwarmIo')
    const migration = ctx.get('agySwarmMigration')
    const runtime = ctx.get('agySwarmRuntime') as
      { readonly provider?: { readonly line?: unknown } } | undefined
    const active = swarm !== undefined
    if (!active) {
      assert.equal(io, undefined, `Expected agySwarmIo inactive for ${options.runtimeVersion}`)
      assert.equal(
        migration,
        undefined,
        `Expected agySwarmMigration inactive for ${options.runtimeVersion}`,
      )
      assert.equal(
        runtime,
        undefined,
        `Expected agySwarmRuntime inactive for ${options.runtimeVersion}`,
      )
      return { active: false, line: null }
    }
    assert(
      migration !== undefined,
      `Expected agySwarmMigration active for ${options.runtimeVersion}`,
    )
    const line = typeof runtime?.provider?.line === 'string' ? runtime.provider.line : null
    assert(
      line === '0.3' || line === '0.4',
      `Unexpected runtime line for ${options.runtimeVersion}`,
    )
    return { active: true, line }
  } finally {
    await ctx.fiber.dispose()
  }
}

const { archive, rejectedVersions, runtimeInactiveVersions, hosts } = parseCliArgs(
  process.argv.slice(2),
)
const manifest = z
  .looseObject({
    name: z.literal('dsh-swarmbeat'),
    version: z.string(),
    dependencies: z.record(z.string(), z.string()).optional(),
    engines: z.object({ dsh: z.string() }),
    peerDependencies: z.record(z.string().regex(/^@deepseek-ai\/[a-z0-9-]+$/), z.string()),
  })
  .parse(
    JSON.parse(
      execFileSync('tar', ['-xOzf', archive, 'package/package.json'], {
        encoding: 'utf8',
      }),
    ),
  )
const forbiddenDependencies = Object.keys(manifest.dependencies ?? {}).filter((name) =>
  name.startsWith('@deepseek-ai/dsh'),
)
assert.deepEqual(
  forbiddenDependencies,
  [],
  `Forbidden @deepseek-ai/dsh* runtime dependencies: ${forbiddenDependencies.join(', ')}`,
)
const dshPeerRanges = Object.entries(manifest.peerDependencies)
  .filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))
  .map(([, range]) => range)
assert(dshPeerRanges.length >= 1, 'Expected @deepseek-ai/dsh-* peerDependencies')

const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
const results = []

for (let hostIndex = 0; hostIndex < hosts.length; hostIndex += 1) {
  const modules = hosts[hostIndex]!
  const boot = resolve(modules, '@deepseek-ai/dsh-app-boot/lib/index.js')
  const { evaluatePluginCompatibility, getDshRuntimeVersion } = z
    .object({
      evaluatePluginCompatibility: z.function({ input: z.array(z.unknown()), output: z.unknown() }),
      getDshRuntimeVersion: z.function(),
    })
    .parse(await import(pathToFileURL(boot).href))
  const bootRequire = createRequire(boot)
  const semver = z
    .object({
      satisfies: z.function({
        input: [z.string(), z.string(), z.object({ includePrerelease: z.boolean() }).optional()],
        output: z.boolean(),
      }),
    })
    .parse(bootRequire('semver')) as SemverLike
  const dsh = z.string().parse(getDshRuntimeVersion())
  const dshRangeSatisfied = semver.satisfies(dsh, manifest.engines.dsh, {
    includePrerelease: true,
  })
  assert.equal(dshRangeSatisfied, true, `${dsh} outside engines.dsh=${manifest.engines.dsh}`)
  assert.equal(evaluatePluginCompatibility(manifest), undefined)

  const peers: Record<string, string> = {}
  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    const direct = resolve(modules, name, 'package.json')
    const filename = existsSync(direct) ? direct : bootRequire.resolve(name + '/package.json')
    const { version } = z
      .object({ version: z.string() })
      .parse(JSON.parse(readFileSync(filename, 'utf8')))
    assert.equal(
      semver.satisfies(version, range),
      true,
      `${name}@${version} outside normal SemVer peer range ${range}`,
    )
    if (name.startsWith('@deepseek-ai/dsh-')) {
      assert.equal(version, dsh, `Expected lockstep peer ${name}@${version} to match ${dsh}`)
    }
    peers[name] = version
  }

  const rejected = rejectedVersions.map((runtimeVersion) => {
    const issue = z
      .looseObject({
        name: z.literal(manifest.name),
        version: z.literal(manifest.version),
        exempted: z.literal(false),
        runtimeVersion: z.literal(runtimeVersion),
        requirements: z.object({ 'engines.dsh': z.literal(manifest.engines.dsh) }),
      })
      .parse(evaluatePluginCompatibility(manifest, {}, runtimeVersion))
    const rangeSatisfied = semver.satisfies(runtimeVersion, manifest.engines.dsh, {
      includePrerelease: true,
    })
    const peerSatisfied = dshPeerRanges.every((range) => semver.satisfies(runtimeVersion, range))
    assert.equal(rangeSatisfied, false, `Expected ${runtimeVersion} outside engines.dsh`)
    assert.equal(peerSatisfied, false, `Expected ${runtimeVersion} outside normal peer ranges`)
    return {
      ...issue,
      dshRangeSatisfied: rangeSatisfied,
      peerRangeSatisfied: peerSatisfied,
    }
  })

  const stageRoot = mkdtempSync(join(tmpdir(), `swarmbeat-compat-${String(hostIndex)}-`))
  try {
    const pluginStage = join(stageRoot, 'plugin')
    mkdirSync(pluginStage, { recursive: true })
    symlinkSync(
      modules,
      join(stageRoot, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    execFileSync('tar', ['-xzf', archive, '-C', pluginStage])

    const cordisEntry = bootRequire.resolve('@deepseek-ai/cordis')
    const { Context: CordisContext } = z
      .object({
        Context: z.custom<new () => CordisContextLike>((value) => typeof value === 'function'),
      })
      .parse(await import(pathToFileURL(cordisEntry).href))

    const hostEntryPath = join(pluginStage, 'package/lib/index.js')
    const clientEntryPath = join(pluginStage, 'package/lib/client.js')
    const hostPlugin = (await import(
      `${pathToFileURL(hostEntryPath).href}?host=${String(hostIndex)}`
    )) as HostPluginModule
    const applyClient = loadClientApplyFromBundle(clientEntryPath)

    const expectedLine = dsh.startsWith('0.3.') ? '0.3' : '0.4'
    const activeHost = await probeHostActivation({
      ContextCtor: CordisContext,
      hostPlugin,
      stageRoot,
      label: 'anchor',
      runtimeVersion: dsh,
      useLegacyResolution: expectedLine === '0.3',
    })
    const activeClient = probeClientActivation(applyClient, dsh)
    assert.equal(activeHost.active, true, `Expected packed host active on ${dsh}`)
    assert.equal(activeHost.line, expectedLine, `Expected provider line ${expectedLine} on ${dsh}`)
    assert.equal(activeClient, true, `Expected packed client active on ${dsh}`)

    const runtimeInactive = []
    for (let idx = 0; idx < runtimeInactiveVersions.length; idx += 1) {
      const runtimeVersion = runtimeInactiveVersions[idx]!
      const rangeSatisfied = semver.satisfies(runtimeVersion, manifest.engines.dsh, {
        includePrerelease: true,
      })
      const installerIssue = evaluatePluginCompatibility(manifest, {}, runtimeVersion)
      const installerAdmitted = installerIssue === undefined
      assert.equal(rangeSatisfied, true, `Expected ${runtimeVersion} inside DSH range`)
      assert.equal(
        installerAdmitted,
        true,
        `Expected DSH installer to admit ${runtimeVersion} before runtime gating`,
      )
      const peerRangeSatisfied = dshPeerRanges.every((range) =>
        semver.satisfies(runtimeVersion, range),
      )
      const hostProbe = await probeHostActivation({
        ContextCtor: CordisContext,
        hostPlugin,
        stageRoot,
        label: `inactive-${String(idx)}`,
        runtimeVersion,
        useLegacyResolution: false,
      })
      const clientActive = probeClientActivation(applyClient, runtimeVersion)
      assert.equal(
        hostProbe.active,
        false,
        `Expected packed host inactive on ${runtimeVersion} despite installer admission`,
      )
      assert.equal(
        clientActive,
        false,
        `Expected packed client inactive on ${runtimeVersion} despite installer admission`,
      )
      runtimeInactive.push({
        runtimeVersion,
        dshRangeSatisfied: rangeSatisfied,
        installerAdmitted,
        peerRangeSatisfied,
        hostActive: hostProbe.active,
        clientActive,
      })
    }

    results.push({
      dsh,
      dshRangeSatisfied,
      peerCheck: { includePrerelease: false, passed: true },
      runtime: {
        line: expectedLine,
        hostActive: activeHost.active,
        clientActive: activeClient,
      },
      rejected,
      runtimeInactive,
      peers,
    })
  } finally {
    rmSync(stageRoot, { recursive: true, force: true })
  }
}

console.log(JSON.stringify({ sha256, engines: manifest.engines.dsh, results }, null, 2))
