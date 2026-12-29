import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import {
  buildSessionHeader,
  type SessionEvent,
  type SessionId,
  type SessionSeq,
} from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE } from '@shared'
import { DshAgentAdapter, lookupDshRuntimeProvider } from '@host/adapter'
import { Board } from '@host/board'
import * as commandsPlugin from '@host/commands'
import * as hostPlugin from '@host'
import * as toolsPlugin from '@host/tools'

interface TrackingHostServices {
  readonly commands: Map<string, CommandDefinition>
  readonly commandRegisterCalls: string[]
  readonly routes: Map<string, ConnectionFetchRoute>
  readonly routeRegisterCalls: string[]
  readonly projections: Set<string>
  readonly rootAgent: Agent
}

function createTrackingHostServices(ctx: Context, ws: string): TrackingHostServices {
  const commands = new Map<string, CommandDefinition>()
  const commandRegisterCalls: string[] = []
  const routes = new Map<string, ConnectionFetchRoute>()
  const routeRegisterCalls: string[] = []
  const projections = new Set<string>()

  ctx.provide('commands', {
    register: (def: CommandDefinition) => {
      commandRegisterCalls.push(def.name)
      commands.set(def.name, def)
      return () => {
        if (commands.get(def.name) === def) commands.delete(def.name)
      }
    },
  })
  ctx.provide('tools', {
    register: () => () => undefined,
    restrict: () => () => undefined,
  })
  ctx.provide('connection', {
    fetch: {
      register: (route: ConnectionFetchRoute) => {
        routeRegisterCalls.push(route.path)
        routes.set(route.path, route)
        return () => {
          if (routes.get(route.path) === route) routes.delete(route.path)
        }
      },
    },
  })
  ctx.provide('sessionProjections', {
    register: async (def: { readonly key: string }) => {
      projections.add(def.key)
      return {
        dispose: () => {
          projections.delete(def.key)
        },
      }
    },
  })

  const events: SessionEvent[] = []
  const header = buildSessionHeader('root-admission' as SessionId, { cwd: ws })
  const sessionData = {
    header,
    inheritedEventCount: 0 as never,
    get seq() {
      return events.length as never
    },
    get isEmpty() {
      return events.length === 0
    },
    async readEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(from as number, to as number))
    },
    eventAt(seq: SessionSeq) {
      return events[seq as number]
    },
    snapshotEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(from as number, to as number))
    },
    evaluateState() {
      return undefined as never
    },
    async fork() {
      throw new Error('not implemented in test')
    },
    append(added: readonly SessionEvent[]) {
      for (const item of added) events.push(item)
    },
    readonlyView() {
      return sessionData as never
    },
  }
  const rootSession = Session.fromData(sessionData as never, { mode: 'create' })
  const rootAgent = {
    id: 'root-admission' as SessionId,
    status: 'idle',
    session: rootSession,
    ctx: {
      on: ctx.on.bind(ctx),
      tools: {
        register: () => () => undefined,
        restrict: () => () => undefined,
      },
      systemPrompt: {
        section: () => () => undefined,
      },
    },
    model: {
      current: () => ({ provider: 'mock', model: 'mock-fast' }),
      select: () => undefined,
    },
    options: {},
    followup: () => undefined,
    inject: () => undefined,
    steer: () => undefined,
    cancel: () => undefined,
  } as unknown as Agent

  ctx.provide('agents', {
    get: (id: SessionId) => (id === rootAgent.id ? rootAgent : undefined),
    list: () => [rootAgent],
    createFromData: () => {
      throw new Error('method presence must never drive runtime admission')
    },
  })

  return {
    commands,
    commandRegisterCalls,
    routes,
    routeRegisterCalls,
    projections,
    rootAgent,
  }
}

function provideInstallationAppBoot(
  ctx: Context,
  entries: readonly {
    readonly name: string
    readonly scope: 'installation' | 'profile'
    readonly version: string | undefined
  }[],
): void {
  ctx.provide('pluginPackages', {
    resolution: {
      entries: entries.map((entry) => ({
        ...entry,
        packageDir: `/fake/${entry.name}`,
        declarer: '@deepseek-ai/dsh',
      })),
    },
  })
}

describe('host runtime admission, provider selection, and scoped lifecycle', () => {
  const dirs: string[] = []
  const contexts: Context[] = []

  afterEach(async () => {
    while (contexts.length > 0) await contexts.pop()?.fiber.dispose()
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  function packageAdmission(runtimeVersion?: string) {
    const home = mkdtempSync(join(tmpdir(), 'swarmbeat-package-'))
    dirs.push(home)
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { home, runtimeVersion })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const config = hostPlugin.Config({ enabled: false, dataDir: join(home, 'data') })
    return { ctx, warn, apply: () => hostPlugin.apply(ctx, config) }
  }

  describe.each([
    ['0.3.0-rc.5', '0.3'],
    ['0.4.0-rc.1', '0.4'],
  ] as const)('package evidence on DSH %s', (version, line) => {
    const entry = { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version } as const

    it('selects only the installation app-boot despite a profile override', async () => {
      const { ctx, warn, apply } = packageAdmission()
      provideInstallationAppBoot(ctx, [entry, { ...entry, scope: 'profile', version: '0.5.0' }])
      await apply()
      expect(lookupDshRuntimeProvider(ctx)?.line).toBe(line)
      expect(warn).not.toHaveBeenCalled()
    })

    it('rejects duplicate installation app-boot entries with identical versions', async () => {
      const { ctx, warn, apply } = packageAdmission()
      provideInstallationAppBoot(ctx, [entry, entry])
      await apply()
      expect(ctx.get('agySwarmRuntime') === undefined).toBe(true)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Multiple installation-scope @deepseek-ai/dsh-app-boot entries'),
      )
    })
  })

  it('rejects a non-array package inventory even with a supported profile version', async () => {
    const { ctx, warn, apply } = packageAdmission('0.4.0-rc.1')
    ctx.provide('pluginPackages', { resolution: { entries: {} } })
    await apply()
    expect(ctx.get('agySwarmRuntime') === undefined).toBe(true)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('pluginPackages.resolution.entries is malformed'),
    )
  })

  it('admits DSH 0.3 via unique installation app-boot entry while ignoring profile overrides and method presence', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-admit-03-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const services = createTrackingHostServices(ctx, ws)
    ctx.provide('profileContext', { home: root, dir: join(root, 'profiles', 'default') })
    provideInstallationAppBoot(ctx, [
      { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: '0.3.0-rc.5' },
      { name: '@deepseek-ai/dsh-app-boot', scope: 'profile', version: '0.4.0-rc.1' },
      { name: '@deepseek-ai/dsh', scope: 'installation', version: '0.4.0-rc.1' },
    ])

    await ctx.plugin(commandsPlugin)
    await ctx.plugin(toolsPlugin)
    expect(services.commands.size).toBe(0)

    await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })

    expect(ctx.get('agySwarm')).toBeDefined()
    expect(ctx.get('agySwarmIo')).toBeDefined()
    const runtimeSvc = ctx.get('agySwarmRuntime') as
      { readonly provider: { readonly line: string } } | undefined
    expect(runtimeSvc?.provider.line).toBe('0.3')
    expect(services.commands.has('swarmit')).toBe(true)
    expect(services.routes.has('/api/agy-swarm/snapshot')).toBe(true)
    expect(services.projections.has('agySwarm')).toBe(true)
  })

  it('keeps SwarmBeat completely inactive on missing, malformed, conflicting, or unsupported host releases', async () => {
    const cases: ReadonlyArray<{
      readonly label: string
      readonly setup: (ctx: Context, home: string) => void
      readonly expectedReasonPattern: RegExp
    }> = [
      {
        label: 'missing metadata',
        setup: () => undefined,
        expectedReasonPattern: /missing/i,
      },
      {
        label: 'profile-only app-boot override without installation entry',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home })
          provideInstallationAppBoot(ctx, [
            { name: '@deepseek-ai/dsh-app-boot', scope: 'profile', version: '0.3.0-rc.5' },
          ])
        },
        expectedReasonPattern: /missing/i,
      },
      {
        label: 'installation app-boot lacking version',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home })
          provideInstallationAppBoot(ctx, [
            { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: undefined },
          ])
        },
        expectedReasonPattern: /missing/i,
      },
      {
        label: 'malformed runtimeVersion',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home, runtimeVersion: 'not-semver' })
        },
        expectedReasonPattern: /semver|malformed/i,
      },
      {
        label: 'conflicting runtimeVersion vs installation app-boot',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home, runtimeVersion: '0.4.0-rc.1' })
          provideInstallationAppBoot(ctx, [
            { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: '0.3.0-rc.5' },
          ])
        },
        expectedReasonPattern: /conflict/i,
      },
      {
        label: 'duplicate installation app-boot entries',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home })
          provideInstallationAppBoot(ctx, [
            { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: '0.3.0-rc.5' },
            { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: '0.3.0-rc.5' },
          ])
        },
        expectedReasonPattern: /multiple|conflict/i,
      },
      {
        label: 'unsupported 0.2.2-rc.5',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home, runtimeVersion: '0.2.2-rc.5' })
        },
        expectedReasonPattern: /0\.2\.2-rc\.5/,
      },
      {
        label: 'unsupported 0.4.0-rc.0',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home, runtimeVersion: '0.4.0-rc.0' })
        },
        expectedReasonPattern: /0\.4\.0-rc\.0/,
      },
      {
        label: 'unsupported 0.4.0-rc.1.preview',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home, runtimeVersion: '0.4.0-rc.1.preview' })
        },
        expectedReasonPattern: /0\.4\.0-rc\.1\.preview/,
      },
      {
        label: 'unsupported 0.4.1-rc.1',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home, runtimeVersion: '0.4.1-rc.1' })
        },
        expectedReasonPattern: /0\.4\.1-rc\.1/,
      },
      {
        label: 'unsupported 0.5.0',
        setup: (ctx, home) => {
          ctx.provide('profileContext', { home, runtimeVersion: '0.5.0' })
        },
        expectedReasonPattern: /0\.5\.0/,
      },
    ]

    for (const testCase of cases) {
      const root = mkdtempSync(join(tmpdir(), 'swarmbeat-reject-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const seedBoard = new Board({
        dir: join(dataDir, 'root-admission'),
        swarmId: 'root-admission',
      })
      seedBoard.addMember({
        name: 'coordinator',
        role: 'coordinator',
        model: 'mock-fast',
        conversation_id: 'root-admission',
        dsh_session_id: 'root-admission',
      })
      seedBoard.close()

      const ctx = new Context()
      contexts.push(ctx)
      const services = createTrackingHostServices(ctx, ws)
      testCase.setup(ctx, root)

      const warnings: string[] = []
      vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => {
        warnings.push(String(message))
      })

      await ctx.plugin(commandsPlugin)
      await ctx.plugin(toolsPlugin)
      await ctx.plugin(hostPlugin, { enabled: true, dataDir })

      expect(ctx.get('agySwarm') === undefined, testCase.label).toBe(true)
      expect(ctx.get('agySwarmIo') === undefined, testCase.label).toBe(true)
      expect(ctx.get('agySwarmRuntime') === undefined, testCase.label).toBe(true)
      expect(services.commands.size, testCase.label).toBe(0)
      expect(services.routes.size, testCase.label).toBe(0)
      expect(services.projections.size, testCase.label).toBe(0)
      expect(existsSync(join(root, 'swarmbeat', 'swarmbeat.sqlite')), testCase.label).toBe(false)
      expect(existsSync(join(dataDir, 'root-admission', '.writer.lock')), testCase.label).toBe(
        false,
      )
      expect(
        warnings.some((msg) => testCase.expectedReasonPattern.test(msg)),
        `${testCase.label}: ${warnings.join(' | ')}`,
      ).toBe(true)
    }
  })

  it('admits DSH 0.4 releases via the 0.4 provider slot without loading 0.3', async () => {
    for (const version of ['0.4.0-rc.1', '0.4.0', '0.4.2'] as const) {
      const root = mkdtempSync(join(tmpdir(), 'swarmbeat-04-slot-'))
      const ws = join(root, 'ws')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const ctx = new Context()
      contexts.push(ctx)
      const services = createTrackingHostServices(ctx, ws)
      ctx.provide('profileContext', { home: root, runtimeVersion: version })
      provideInstallationAppBoot(ctx, [
        { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version },
      ])

      await ctx.plugin(commandsPlugin)
      await ctx.plugin(toolsPlugin)
      await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })

      expect(ctx.get('agySwarm'), version).toBeDefined()
      expect(ctx.get('agySwarmIo'), version).toBeDefined()
      const runtimeSvc = ctx.get('agySwarmRuntime') as
        { readonly provider: { readonly line: string } } | undefined
      expect(runtimeSvc?.provider.line, version).toBe('0.4')
      expect(services.commands.has('swarmit'), version).toBe(true)
      expect(services.routes.has('/api/agy-swarm/snapshot'), version).toBe(true)
      expect(services.projections.has('agySwarm'), version).toBe(true)
    }
  })

  it('permits /swarmit settings on a supported profile with activation disabled and supports minimal profiles', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-disabled-minimal-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const disabledCtx = new Context()
    contexts.push(disabledCtx)
    const services = createTrackingHostServices(disabledCtx, ws)
    disabledCtx.provide('profileContext', { home: root })
    provideInstallationAppBoot(disabledCtx, [
      { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: '0.3.0-rc.5' },
    ])

    await disabledCtx.plugin(commandsPlugin)
    await disabledCtx.plugin(hostPlugin, { enabled: false, dataDir: join(root, 'data') })

    const swarmit = services.commands.get('swarmit')
    expect(swarmit).toBeDefined()
    const settingsRes = await swarmit!.handler({
      commandId: 'cmd-settings' as never,
      agent: services.rootAgent,
      rawInput: 'settings',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(settingsRes).toEqual({
      kind: 'success',
      text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
    })

    const goalRes = await swarmit!.handler({
      commandId: 'cmd-goal' as never,
      agent: services.rootAgent,
      rawInput: 'ship it',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(goalRes.kind).toBe('error')
    expect(goalRes.text).toMatch(/disabled/i)

    const minimalCtx = new Context()
    contexts.push(minimalCtx)
    minimalCtx.provide('profileContext', { home: root })
    provideInstallationAppBoot(minimalCtx, [
      { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: '0.3.0-rc.1' },
    ])
    await minimalCtx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'minimal-data') })
    expect(minimalCtx.get('agySwarm')).toBeDefined()
  })

  it('keeps exactly one live registration set and releases leases across disable, reload, and enable cycles', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-reload-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const services = createTrackingHostServices(ctx, ws)
    ctx.provide('profileContext', { home: root })
    provideInstallationAppBoot(ctx, [
      { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: '0.3.0-rc.5' },
    ])

    await ctx.plugin(commandsPlugin)
    await ctx.plugin(toolsPlugin)

    const firstFork = await ctx.plugin(hostPlugin, { enabled: true, dataDir })
    const initialCommandCount = services.commands.size
    const initialRouteCount = services.routes.size
    expect(initialCommandCount).toBeGreaterThan(0)
    expect(initialRouteCount).toBeGreaterThan(0)

    const activateFirst = await services.commands.get('swarmit')!.handler({
      commandId: 'cmd-1' as never,
      agent: services.rootAgent,
      rawInput: 'first cycle',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(activateFirst.kind).toBe('success')
    expect(existsSync(join(dataDir, 'root-admission', '.writer.lock'))).toBe(true)

    await firstFork.dispose()

    expect(ctx.get('agySwarm')).toBeUndefined()
    expect(ctx.get('agySwarmIo')).toBeUndefined()
    expect(ctx.get('agySwarmRuntime')).toBeUndefined()
    expect(services.commands.size).toBe(0)
    expect(services.routes.size).toBe(0)
    expect(services.projections.size).toBe(0)
    expect(existsSync(join(dataDir, 'root-admission', '.writer.lock'))).toBe(false)

    const secondFork = await ctx.plugin(hostPlugin, { enabled: true, dataDir })
    expect(ctx.get('agySwarm')).toBeDefined()
    expect(services.commands.size).toBe(initialCommandCount)
    expect(services.routes.size).toBe(initialRouteCount)
    expect(services.projections.size).toBe(2)

    const activateSecond = await services.commands.get('swarmit')!.handler({
      commandId: 'cmd-2' as never,
      agent: services.rootAgent,
      rawInput: 'second cycle',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(activateSecond.kind).toBe('success')
    expect(services.commandRegisterCalls.length).toBe(initialCommandCount * 2)
    expect(services.routeRegisterCalls.length).toBe(initialRouteCount * 2)

    await secondFork.dispose()
    expect(services.commands.size).toBe(0)
    expect(services.routes.size).toBe(0)
    expect(existsSync(join(dataDir, 'root-admission', '.writer.lock'))).toBe(false)
  })

  it('cancels pending work and releases host listeners when disposing the active agySwarm scope', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-cancel-pending-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const services = createTrackingHostServices(ctx, ws)

    const activeListeners = new Map<string, number>()
    const originalOn = ctx.on.bind(ctx)
    vi.spyOn(ctx, 'on').mockImplementation(((event: string, listener: unknown) => {
      activeListeners.set(event, (activeListeners.get(event) ?? 0) + 1)
      const dispose = originalOn(event as never, listener as never)
      let released = false
      return () => {
        if (!released) {
          released = true
          activeListeners.set(event, Math.max(0, (activeListeners.get(event) ?? 1) - 1))
        }
        return dispose()
      }
    }) as typeof ctx.on)

    const flushStarted = Promise.withResolvers<void>()
    const releaseFlush = Promise.withResolvers<boolean>()
    ctx.provide('profileContext', { home: root, dir: join(root, 'profiles', 'default') })
    provideInstallationAppBoot(ctx, [
      { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: '0.3.0-rc.5' },
    ])
    ctx.provide('sessions', {
      flush: () => {
        flushStarted.resolve()
        return releaseFlush.promise
      },
    })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id, createdAt: services.rootAgent.session.header.createdAt },
        close: async () => undefined,
      }),
    })

    const fork = await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })
    expect(activeListeners.get('agent/created')).toBeGreaterThan(0)
    expect(activeListeners.get('agent/disposed')).toBeGreaterThan(0)
    expect(activeListeners.get('session/created')).toBeGreaterThan(0)

    const executor = ctx.agySwarm.getSessionExecutor()!
    const inFlightSave = executor.saveForSession({
      sessionId: services.rootAgent.id,
      provider: '',
      model: '',
      effort: '',
      createdAt: services.rootAgent.session.header.createdAt,
      rev: 0,
    })

    await flushStarted.promise
    const queuedSave = executor.saveForSession({
      sessionId: services.rootAgent.id,
      provider: '',
      model: '',
      effort: '',
      createdAt: services.rootAgent.session.header.createdAt,
      rev: 0,
    })

    const disposePromise = fork.dispose()
    expect(await queuedSave).toEqual({ ok: false, status: 409 })

    releaseFlush.resolve(true)
    await disposePromise

    expect(await inFlightSave).toEqual({ ok: false, status: 409 })
    expect(activeListeners.get('agent/created')).toBe(0)
    expect(activeListeners.get('agent/disposed')).toBe(0)
    expect(activeListeners.get('session/created')).toBe(0)
  })

  it('requires an injected or mounted DshRuntimeProvider when constructing DshAgentAdapter', () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-adapter-provider-'))
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const services = createTrackingHostServices(ctx, root)

    expect(() => new DshAgentAdapter(ctx, services.rootAgent)).toThrow(/runtime provider/i)
  })
})
