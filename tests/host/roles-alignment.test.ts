import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NATIVE_MEMBER_KEYS, resolvePublicRole, SWARM_MEMBER_ROLES } from '@shared'
import { Board, isBoardStorageError } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { DshAgentComposer, DshSessionRegistry } from '@host/adapter'
import { createDsh03RuntimeProvider, createDsh04RuntimeProvider } from '@fixtures/dsh-runtime'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []
type GuardCall = { readonly name?: string; readonly tool?: string; readonly arguments?: unknown }

function makeHarness(prefix = 'swarmbeat-t13-', maxLiveWorkers = 12) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(root)
  const dir = join(root, 'board')
  const adapter = new ScriptedSwarmAdapter({
    swarmDir: dir,
    workspaceRoot: root,
    models: ['mock-fast'],
  })
  const swarm = new SwarmOrchestrator({
    dir,
    swarmId: 'roles-test',
    workspaceRoot: root,
    maxLiveWorkers,
    adapter,
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  return { root, dir, adapter, swarm }
}

function makeFakeComposerAgent(options: {
  readonly id: string
  readonly cwd: string
  readonly sandboxMode?: string
  readonly hasSandboxPolicy?: boolean
}) {
  const registeredTools: string[] = []
  const deniedSets: Array<readonly string[]> = []
  const guards: Array<(exec: GuardCall) => unknown> = []
  const sections: Array<{ readonly name: string; readonly order: number; readonly text: string }> =
    []
  const writableRoots: string[] = []
  const sessionEvents: Array<{ readonly type: string; readonly data: unknown }> = []
  let activeSandboxMode = options.sandboxMode

  const session = {
    id: options.id,
    header: { id: options.id, cwd: options.cwd },
    snapshotEvents: () => sessionEvents,
    append(type: string, data: unknown) {
      sessionEvents.push({ type, data })
      if (type === 'sandbox/mode' && typeof data === 'object' && data !== null && 'mode' in data) {
        activeSandboxMode = String((data as { mode: unknown }).mode)
      }
    },
  }

  const tools = {
    register(def: { readonly name: string }) {
      registeredTools.push(def.name)
      return () => undefined
    },
    restrict(spec: { readonly deny?: readonly string[] }) {
      deniedSets.push(spec.deny ?? [])
      return () => undefined
    },
    guard(fn: (exec: GuardCall) => unknown) {
      guards.push(fn)
      return () => {
        const index = guards.indexOf(fn)
        if (index >= 0) guards.splice(index, 1)
      }
    },
  }

  const systemPrompt = {
    getSectionOrder: () => 600,
    section(spec: {
      readonly name: string
      readonly order: number
      readonly text: string
      readonly interpolate?: boolean
    }) {
      sections.push({ name: spec.name, order: spec.order, text: spec.text })
      return () => undefined
    },
  }

  const services: Record<string, unknown> = {
    tools,
    systemPrompt,
    workingDirectory: {
      get: () => options.cwd,
      set: async (_target: unknown, next: string) => next,
    },
  }

  if (options.hasSandboxPolicy !== false) {
    services['sandboxPolicy'] = {
      overrideOf: () => activeSandboxMode,
      resolve: () => (activeSandboxMode !== undefined ? { mode: activeSandboxMode } : undefined),
      registerWritableRoot: (_s: unknown, dir: string) => {
        writableRoots.push(dir)
        return () => undefined
      },
    }
  }

  const ctx = {
    get: (key: string) => services[key],
    on: () => () => undefined,
    tools,
    systemPrompt,
  } as unknown as Context

  const agent = {
    id: options.id,
    ctx,
    session,
    status: 'idle',
    model: { current: () => ({ model: 'mock-fast' }), select: () => undefined },
    options: {},
    followup: () => undefined,
    inject: () => undefined,
  } as unknown as Agent

  return { agent, ctx, registeredTools, deniedSets, guards, sections, writableRoots, sessionEvents }
}

function makeComposer(
  ctx: Context,
  registry: DshSessionRegistry,
  provider = createDsh03RuntimeProvider(),
) {
  return new DshAgentComposer({
    ctx,
    provider,
    registry,
    requireRuntime: () => ({
      channelsEnabled: true,
      resolveMember: () => null,
      assembleMemberPrompt: () => ({ fullText: 'test', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnEnd: () => undefined,
      onAssistantText: () => undefined,
      onUserInput: () => undefined,
      onMentionsAdmitted: () => undefined,
      onPreStep: () => null,
      onTurnStopping: () => Promise.resolve(),
      onTurnError: () => Promise.resolve(),
      onTurnAborted: () => undefined,
      executeTool: () => Promise.resolve({ ok: true } as never),
    }),
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 13 explicit roles, persistence parity, and Verifier confinement', () => {
  it('supports explicit custom names alongside legacy aliases while keeping 15-field 4-role members.json', async () => {
    const { swarm, dir } = makeHarness()
    try {
      const specs = [
        { name: 'api-owner', role: 'worker' },
        { name: 'api-reviewer', role: 'verifier' },
        { name: 'verifier-1' },
        { name: 'monitor' },
        { name: 'narrator' },
        { name: 'team-watch', role: 'monitor' },
        { name: 'progress-reporter', role: 'narrator' },
      ] as const

      for (const spec of specs) {
        const res = await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: spec.name,
          ...('role' in spec ? { role: spec.role } : {}),
          brief: `Role test for ${spec.name}`,
        })
        expect(res.ok, spec.name).toBe(true)
      }

      const rawMembers = JSON.parse(readFileSync(join(dir, 'members.json'), 'utf8')) as {
        members: Record<string, Record<string, unknown>>
      }
      const rawRuntime = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as {
        format_version?: number
        members: Record<string, Record<string, unknown>>
      }

      expect(rawRuntime.format_version).toBe(3)

      for (const [name, entry] of Object.entries(rawMembers.members)) {
        expect(Object.keys(entry).sort(), `${name} keys`).toEqual([...NATIVE_MEMBER_KEYS].sort())
        expect(SWARM_MEMBER_ROLES, `${name} native role`).toContain(entry['role'])
      }

      expect(rawMembers.members['api-reviewer']?.['role']).toBe('worker')
      expect(rawRuntime.members['api-reviewer']?.['duty']).toBe('verifier')
      expect(rawRuntime.members['api-reviewer']?.['public_role']).toBe('verifier')

      expect(rawMembers.members['verifier-1']?.['role']).toBe('worker')
      expect(rawRuntime.members['verifier-1']?.['duty']).toBe('verifier')
      expect(rawRuntime.members['verifier-1']?.['public_role']).toBe('verifier')

      expect(rawMembers.members['team-watch']?.['role']).toBe('monitor')
      expect(rawMembers.members['progress-reporter']?.['role']).toBe('narrator')

      const snapshot = swarm.board.projectionSummary()
      const byName = new Map(snapshot.members.map((m) => [m.name, m]))
      expect(byName.get('api-reviewer')?.duty).toBe('verifier')
      expect(byName.get('api-reviewer')?.public_role).toBe('verifier')
      expect(byName.get('team-watch')?.role).toBe('monitor')
      expect(byName.get('progress-reporter')?.role).toBe('narrator')

      swarm.close()
      const reloaded = new Board({ dir, swarmId: 'roles-test', readOnly: true })
      try {
        expect(reloaded.member('api-reviewer')?.role).toBe('worker')
        expect(reloaded.member('api-reviewer')?.duty).toBe('verifier')
        expect(reloaded.member('api-reviewer')?.public_role).toBe('verifier')
        expect(reloaded.member('team-watch')?.role).toBe('monitor')
        expect(reloaded.member('progress-reporter')?.role).toBe('narrator')
      } finally {
        reloaded.close()
      }
    } finally {
      swarm.close()
    }
  })

  it('rejects invalid roles, reserved names, conflicting aliases, batch conflicts, and unauthorized adds cleanly', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-owner',
        role: 'worker',
        brief: 'Own slice',
      })
      const beforeNames = swarm.board.memberNames()
      const beforeHead = swarm.board.head

      const rejected = [
        {
          actor: 'coordinator',
          args: { action: 'add', name: 'bad-coord', role: 'coordinator', brief: 'x' },
        },
        {
          actor: 'coordinator',
          args: { action: 'add', name: 'bad-enum', role: 'admin', brief: 'x' },
        },
        { actor: 'coordinator', args: { action: 'add', name: 'all', role: 'worker', brief: 'x' } },
        {
          actor: 'coordinator',
          args: { action: 'add', name: 'coordinator-2', role: 'worker', brief: 'x' },
        },
        {
          actor: 'coordinator',
          args: { action: 'add', name: 'monitor-2', role: 'worker', brief: 'x' },
        },
        {
          actor: 'coordinator',
          args: { action: 'add', name: 'narrator', role: 'verifier', brief: 'x' },
        },
        {
          actor: 'coordinator',
          args: { action: 'add', name: 'verifier-1', role: 'monitor', brief: 'x' },
        },
        {
          actor: 'coordinator',
          args: { action: 'add', name: 'verifier', role: 'worker', n: 2, brief: 'x' },
        },
        {
          actor: 'coordinator',
          args: { action: 'add', name: 'api-owner', role: 'verifier', brief: 'x' },
        },
        {
          actor: 'api-owner',
          args: { action: 'add', name: 'sub-verifier', role: 'verifier', brief: 'x' },
        },
        {
          actor: 'api-owner',
          args: { action: 'add', name: 'sub-monitor', role: 'monitor', brief: 'x' },
        },
        {
          actor: 'api-owner',
          args: { action: 'add', name: 'sub-narrator', role: 'narrator', brief: 'x' },
        },
      ]

      for (const entry of rejected) {
        const res = await swarm.executeTool(entry.actor, 'swarm', entry.args)
        expect(res.ok, `${entry.actor}:${JSON.stringify(entry.args)}`).toBe(false)
      }

      expect(swarm.board.memberNames()).toEqual(beforeNames)
      expect(swarm.board.head).toBe(beforeHead)

      const helperRes = await swarm.executeTool('api-owner', 'swarm', {
        action: 'add',
        name: 'owner-helper',
        brief: 'Help api-owner',
      })
      expect(helperRes.ok).toBe(true)
    } finally {
      swarm.close()
    }
  })

  it('blocks direct executeTool bypasses for Verifier, Monitor, and Narrator duties', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-owner',
        role: 'worker',
        brief: 'Implement parser',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-reviewer',
        role: 'verifier',
        brief: 'Review parser',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'team-watch',
        role: 'monitor',
        brief: 'Watch stalls',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'progress-reporter',
        role: 'narrator',
        brief: 'Maintain view.json',
      })

      await expect(
        swarm.executeTool('api-reviewer', 'stage_artifact', { path: 'README.md' }),
      ).rejects.toThrow(/verifier|cannot/i)
      const verifierAdd = await swarm.executeTool('api-reviewer', 'swarm', {
        action: 'add',
        name: 'sub-worker',
        brief: 'delegate',
      })
      expect(verifierAdd.ok).toBe(false)
      await expect(
        swarm.executeTool('api-reviewer', 'swarm', { action: 'kill', name: 'api-owner' }),
      ).rejects.toThrow()
      await expect(
        swarm.executeTool('api-reviewer', 'swarm', {
          action: 'model',
          name: 'api-owner',
          model: 'mock-fast',
        }),
      ).rejects.toThrow()
      await expect(
        swarm.executeTool('api-reviewer', 'swarm', { action: 'title', title: 'Hijack' }),
      ).rejects.toThrow()

      await expect(
        swarm.executeTool('team-watch', 'stage_artifact', { path: 'README.md' }),
      ).rejects.toThrow(/monitor|cannot/i)
      const monitorAdd = await swarm.executeTool('team-watch', 'swarm', {
        action: 'add',
        name: 'mon-child',
        brief: 'no',
      })
      expect(monitorAdd.ok).toBe(false)
      await expect(
        swarm.executeTool('team-watch', 'swarm', { action: 'kill', name: 'api-owner' }),
      ).rejects.toThrow()

      await expect(
        swarm.executeTool('progress-reporter', 'post_message', { to: [], text: 'hello' }),
      ).rejects.toThrow(/narrator|read-only/i)
      await expect(
        swarm.executeTool('progress-reporter', 'stage_artifact', { path: 'README.md' }),
      ).rejects.toThrow(/narrator|cannot/i)
      const narratorAdd = await swarm.executeTool('progress-reporter', 'swarm', {
        action: 'add',
        name: 'nar-child',
        brief: 'no',
      })
      expect(narratorAdd.ok).toBe(false)
    } finally {
      swarm.close()
    }
  })

  function legacyVerifierBoard() {
    const legacyDir = mkdtempSync(join(tmpdir(), 'swarmbeat-legacy-v-'))
    tempDirs.push(legacyDir)
    writeFileSync(
      join(legacyDir, 'members.json'),
      JSON.stringify({
        title: 'Legacy',
        members: {
          coordinator: {
            conversation_id: 'c0',
            model: 'm',
            role: 'coordinator',
            wake_mode: 'mentions',
            wait_since: 0,
            last_read_seq: 0,
            last_nudged_seq: 0,
            last_park_blocked_seq: 0,
            killed: false,
            added_by: null,
            channels: [],
            desired_state: '',
            desired_model: '',
            applied_model: '',
            phase: 'waiting',
          },
          legacyrev: {
            conversation_id: 'c1',
            model: 'm',
            role: 'verifier',
            wake_mode: 'mentions',
            wait_since: 0,
            last_read_seq: 0,
            last_nudged_seq: 0,
            last_park_blocked_seq: 0,
            killed: false,
            added_by: 'coordinator',
            channels: [],
            desired_state: '',
            desired_model: '',
            applied_model: '',
            phase: 'waiting',
          },
        },
      }),
    )
    writeFileSync(
      join(legacyDir, 'runtime.json'),
      JSON.stringify({
        swarm_id: 'legacy-v',
        created_at: new Date().toISOString(),
        finished: false,
        members: {
          coordinator: {
            status: 'waiting',
            paused: false,
            finished: false,
            fork_of: null,
            workspace: { kind: 'inherit', path: legacyDir, owned: false },
            boardToolsUnlocked: true,
            step_count: 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          legacyrev: {
            status: 'waiting',
            paused: false,
            finished: false,
            fork_of: null,
            workspace: { kind: 'inherit', path: legacyDir, owned: false },
            boardToolsUnlocked: true,
            step_count: 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        },
      }),
    )
    return legacyDir
  }

  it('preserves a legacy Verifier origin without granting review rights on a read-only mount', () => {
    const dir = legacyVerifierBoard()
    const board = new Board({ dir, swarmId: 'legacy-v', workspaceRoot: dir, readOnly: true })
    try {
      const member = board.member('legacyrev')!
      expect(member).toMatchObject({ role: 'worker', legacy_role_origin: 'verifier' })
      expect(member.duty).toBeUndefined()
      expect(resolvePublicRole(member)).toBe('worker')
    } finally {
      board.close()
    }
  })

  it('normalizes legacy v1 role=verifier safely without writing back 5th enum and rejects corrupt v2 extensions', () => {
    const legacyDir = legacyVerifierBoard()
    const legacyBoard = new Board({ dir: legacyDir, swarmId: 'legacy-v', workspaceRoot: legacyDir })
    expect(legacyBoard.member('legacyrev')?.role).toBe('worker')
    expect(legacyBoard.member('legacyrev')?.legacy_role_origin).toBe('verifier')
    expect(legacyBoard.member('legacyrev')?.duty).toBeUndefined()
    legacyBoard.setTitle('Legacy Updated')
    legacyBoard.close()

    const savedMembers = JSON.parse(readFileSync(join(legacyDir, 'members.json'), 'utf8')) as {
      members: Record<string, { role: string }>
    }
    expect(savedMembers.members['legacyrev']?.role).toBe('worker')

    const v2CorruptDir = mkdtempSync(join(tmpdir(), 'swarmbeat-v2-corrupt-'))
    tempDirs.push(v2CorruptDir)
    writeFileSync(join(v2CorruptDir, 'members.json'), readFileSync(join(legacyDir, 'members.json')))
    writeFileSync(
      join(v2CorruptDir, 'runtime.json'),
      JSON.stringify({
        format_version: 2,
        swarm_id: 'v2-bad',
        created_at: new Date().toISOString(),
        finished: false,
        members: {
          coordinator: {
            status: 'waiting',
            paused: false,
            finished: false,
            fork_of: null,
            workspace: { kind: 'inherit', path: v2CorruptDir, owned: false },
            boardToolsUnlocked: true,
            step_count: 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        },
      }),
    )
    let err: unknown
    try {
      new Board({ dir: v2CorruptDir, swarmId: 'v2-bad', workspaceRoot: v2CorruptDir })
    } catch (caught) {
      err = caught
    }
    expect(isBoardStorageError(err) && err.diagnostic.code === 'corrupt_extension').toBe(true)
  })

  it('rejects cross-role Fork at preflight and guides cold start while keeping same-role Fork working', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-owner',
        role: 'worker',
        brief: 'Own slice',
      })
      swarm.board.updateMemberMetadata('api-owner', { dsh_last_turn_end: 1 })

      const crossFork = await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-reviewer',
        role: 'verifier',
        fork: 'api-owner',
        brief: 'Independent review',
      })
      expect(crossFork.ok).toBe(false)
      if (!crossFork.ok) {
        expect(crossFork.code).toBe('fork_boundary_unsupported')
        expect(crossFork.reason).toMatch(/cold/i)
      }
      expect(swarm.board.member('api-reviewer')).toBeNull()
    } finally {
      swarm.close()
    }
  })

  it('confines Verifier via DSH tools.restrict, tools.guard, zero writable roots, and verified vs unverified sandbox state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-confine-'))
    tempDirs.push(root)

    const verifiedFake = makeFakeComposerAgent({
      id: 'v-verified',
      cwd: root,
      sandboxMode: 'read-only',
      hasSandboxPolicy: true,
    })
    const verifiedRegistry = new DshSessionRegistry()
    const verifiedComposer = makeComposer(verifiedFake.ctx, verifiedRegistry)
    const lead = makeFakeComposerAgent({ id: 'lead', cwd: root })
    const author = makeFakeComposerAgent({ id: 'author', cwd: root })
    verifiedComposer.applyCoordinatorRestriction(lead.agent)
    await verifiedComposer.composeMember(author.agent, {
      memberName: 'author',
      role: 'worker',
      baseSystemPrompt: 'worker prompt',
      workspace: null,
    })
    const direct = (command: string) => ({ name: 'bash', arguments: { command } })
    const unsafe = direct('node -e "chromium.launchServer({port:9333,headless:true})"')
    expect(lead.guards[0]?.(unsafe)).toBeUndefined()
    await verifiedComposer.composeMember(verifiedFake.agent, {
      memberName: 'api-reviewer',
      role: 'worker',
      duty: 'verifier',
      baseSystemPrompt: 'verifier prompt',
      workspace: { kind: 'inherit', path: root, owned: false },
    })
    expect(verifiedFake.registeredTools).not.toContain('stage_artifact')
    expect(verifiedFake.writableRoots).toEqual([])
    const verifiedDenied = verifiedFake.deniedSets.flat()
    expect(verifiedDenied).toContain('write')
    expect(verifiedDenied).toContain('edit')
    expect(verifiedDenied).toContain('apply_patch')
    expect(verifiedDenied).not.toContain('bash')
    expect(verifiedFake.guards.length).toBeGreaterThanOrEqual(1)
    expect(verifiedFake.guards[0]?.({ tool: 'write' })).toBeTruthy()
    expect(verifiedComposer.lastConfinementOf?.('api-reviewer')).toBe('verified')

    for (const name of ['bash', 'pwsh', 'cua_run_code', 'run_code']) {
      for (const mode of ['workspace-write', 'danger-full-access']) {
        const call = { name, arguments: { sandbox_permissions: mode } }
        expect(verifiedFake.guards[0]?.(call)).toMatch(/read-only.*worker/i)
        expect(author.guards[0]?.(call)).toBeUndefined()
        expect(lead.guards[0]?.(call)).toBeUndefined()
      }
    }

    const outside = mkdtempSync(join(tmpdir(), 'swarmbeat-sibling-'))
    tempDirs.push(outside)
    symlinkSync(outside, join(root, 'linked'), 'junction')
    for (const invocation of [
      { name: 'read', arguments: { file_path: join(outside, 'stage.json') } },
      { name: 'read', arguments: { file_path: 'linked/report.md' } },
      { name: 'glob', arguments: { path: '..', pattern: '**/*' } },
      { name: 'glob', arguments: { pattern: '../**/*.md' } },
      { name: 'grep', arguments: { path: outside, pattern: 'evidence' } },
      { name: 'grep', arguments: { path: 'linked', pattern: 'evidence' } },
      { name: 'bash', arguments: { workdir: outside, command: 'ls .dsh/sessions' } },
      { name: 'pwsh', arguments: { workdir: '..', command: 'Get-ChildItem' } },
      { name: 'bash', arguments: { workdir: root, command: 'ls -la ..; ls -la ../..' } },
      { name: 'bash', arguments: { command: "cat '../sibling/README.md'" } },
      { name: 'bash', arguments: { command: 'printf "%s" "$(cat ../other/README.md)"' } },
      { name: 'pwsh', arguments: { command: 'Get-Content ..\\sibling\\README.md' } },
    ]) {
      expect(verifiedFake.guards[0]?.(invocation)).toMatch(/workspace.*evidence/i)
      expect(author.guards[0]?.(invocation)).toBeUndefined()
      expect(lead.guards[0]?.(invocation)).toBeUndefined()
    }
    for (const invocation of [
      { name: 'read', arguments: { file_path: join(root, 'README.md') } },
      { name: 'read', arguments: { file_path: 'src/index.ts' } },
      { name: 'glob', arguments: { path: root, pattern: '**/*.md' } },
      { name: 'grep', arguments: { pattern: '../outside' } },
      { name: 'bash', arguments: { workdir: root, command: 'git diff' } },
      { name: 'bash', arguments: { workdir: join(root, 'src'), command: 'cat ../README.md' } },
      { name: 'bash', arguments: { command: 'git diff main..HEAD' } },
    ])
      expect(verifiedFake.guards[0]?.(invocation)).toBeUndefined()

    for (const { guards } of [lead, author, verifiedFake]) {
      const guard = guards[0]
      expect(guard?.(unsafe)).toMatch(/one-shot/i)
      expect(
        guard?.({
          name: 'cua_run_code',
          arguments: { code: 'await pw.chromium.launchServer({port:9445})' },
        }),
      ).toMatch(/one-shot/i)
      expect(
        guard?.({ name: 'cua_run_code', arguments: { code: 'inspect(await page.title())' } }),
      ).toBeUndefined()
      expect(guard?.(direct('mkdir -p qa && chmod 777 qa && ls -ld qa'))).toMatch(/permissions/i)
      expect(guard?.(direct("chrome --remote-allow-origins='*'"))).toMatch(/one-shot/i)
      expect(guard?.({ name: 'terminal_send', arguments: { text: 'chmod 0777 qa' } })).toBeTruthy()
      expect(guard?.(direct('chmod 700 qa && node smoke.mjs'))).toBeUndefined()
      expect(guard?.(direct('node -e "chromium.launch({headless:true})"'))).toBeUndefined()
      expect(guard?.(direct('rg "launchServer" qa'))).toBeUndefined()
      expect(guard?.(direct('echo "chmod 777 qa"'))).toBeUndefined()
      expect(guard?.({ name: 'post_message', arguments: { text: 'chmod 777 qa' } })).toBeUndefined()
    }
    const connect = direct('node -e "chromium.connect(endpoint)"')
    expect(verifiedFake.guards[0]?.(connect)).toMatch(/read-only/i)
    expect(lead.guards[0]?.(connect)).toBeUndefined()
    const local = direct(`node -e "chromium.launchServer({host:'127.0.0.1',port:0})"`)
    expect(lead.guards[0]?.(local)).toBeUndefined()
    expect(
      lead.guards[0]?.(direct(`node -e "chromium.launchServer({host:'0.0.0.0'})"`)),
    ).toBeTruthy()
    expect(
      lead.guards[0]?.(direct(`node -e "chromium.launchServer();f({host:'127.0.0.1'})"`)),
    ).toBeTruthy()
    expect(
      lead.guards[0]?.(
        direct(`node -e "chromium.launchServer({host:'localhost'});chromium.launchServer()"`),
      ),
    ).toBeTruthy()
    expect(verifiedFake.guards[0]?.(local)).toMatch(/read-only/i)
    verifiedComposer.releaseCoordinatorRestriction()
    expect(lead.guards).toHaveLength(0)
    verifiedComposer.applyCoordinatorRestriction(lead.agent)
    expect(lead.guards[0]?.(unsafe)).toBeTruthy()
    verifiedRegistry.disposeMemberDisposers('api-reviewer')
    expect(lead.guards[0]?.(unsafe)).toBeUndefined()
    expect(verifiedFake.guards).toHaveLength(0)
    verifiedComposer.detachCoordinatorSurface()
    expect(lead.guards).toHaveLength(0)

    const unverifiedFake = makeFakeComposerAgent({
      id: 'v-unverified',
      cwd: root,
      hasSandboxPolicy: false,
    })
    const unverifiedRegistry = new DshSessionRegistry()
    const unverifiedComposer = makeComposer(unverifiedFake.ctx, unverifiedRegistry)
    await unverifiedComposer.composeMember(unverifiedFake.agent, {
      memberName: 'api-reviewer',
      role: 'worker',
      duty: 'verifier',
      baseSystemPrompt: 'verifier prompt',
      workspace: { kind: 'inherit', path: root, owned: false },
    })
    const unverifiedDenied = unverifiedFake.deniedSets.flat()
    expect(unverifiedDenied).toContain('cua_run_code')
    expect(unverifiedDenied).toContain('write')
    expect(unverifiedDenied).toContain('bash')
    expect(unverifiedDenied).toContain('terminal_open')
    expect(unverifiedComposer.lastConfinementOf?.('api-reviewer')).toBe('unverified')

    for (const spec of [
      { memberName: 'scribe', role: 'narrator' as const, deniesWrite: false },
      { memberName: 'watchdog', role: 'monitor' as const, deniesWrite: true },
    ]) {
      const obsFake = makeFakeComposerAgent({
        id: `obs-${spec.memberName}`,
        cwd: root,
        hasSandboxPolicy: true,
      })
      const obsRegistry = new DshSessionRegistry()
      const obsComposer = makeComposer(obsFake.ctx, obsRegistry)
      await obsComposer.composeMember(obsFake.agent, {
        memberName: spec.memberName,
        role: spec.role,
        baseSystemPrompt: `${spec.role} prompt`,
        workspace: { kind: 'inherit', path: root, owned: false },
      })
      const denied = obsFake.deniedSets.flat()
      expect(denied, spec.memberName).toContain('cua_run_code')
      expect(denied, spec.memberName).toContain('bash')
      expect(denied, spec.memberName).not.toContain('run_code')
      expect(obsFake.guards[0]?.({ tool: 'cua_run_code' }), spec.memberName).toMatch(/denied/i)
      expect(obsFake.guards[0]?.({ tool: 'run_code' }), spec.memberName).toBeUndefined()
      if (spec.deniesWrite) {
        expect(denied, spec.memberName).toContain('write')
      } else {
        expect(denied, spec.memberName).not.toContain('write')
      }
    }
  })

  describe.each([
    ['0.3', createDsh03RuntimeProvider],
    ['0.4', createDsh04RuntimeProvider],
  ] as const)('Monitor tool boundary on DSH %s', (_version, createProvider) => {
    function observer() {
      const cwd = mkdtempSync(join(tmpdir(), 'swarmbeat-observer-'))
      tempDirs.push(cwd)
      const fake = makeFakeComposerAgent({ id: 'watch', cwd })
      const registry = new DshSessionRegistry()
      const composer = makeComposer(fake.ctx, registry, createProvider())
      const compose = () =>
        composer.composeMember(fake.agent, {
          memberName: 'watch',
          role: 'monitor',
          baseSystemPrompt: 'monitor prompt',
          workspace: { kind: 'inherit', path: cwd, owned: false },
        })
      return { ...fake, registry, compose }
    }

    it('denies both CUA entry points by execution name and releases the guard on disposal', async () => {
      const { compose, deniedSets, guards, registry } = observer()
      await compose()
      await compose()
      expect(guards).toHaveLength(1)
      for (const name of ['cua_run_code', 'cua']) {
        expect(deniedSets.flat()).toContain(name)
        expect(guards[0]?.({ name, arguments: {} })).toContain(`tool "${name}" is denied`)
        expect(guards[0]?.({ name, tool: 'read_board' })).toContain(`tool "${name}" is denied`)
      }
      for (const name of ['read_board', 'swarm_wait', 'post_message', 'run_code'])
        expect(guards[0]?.({ name })).toBeUndefined()
      registry.disposeMemberDisposers('watch')
      expect(guards).toHaveLength(0)
    })

    it('refuses to compose a Monitor without a dispatch guard before exposing member tools', async () => {
      const { ctx, compose, registeredTools, sections } = observer()
      Reflect.deleteProperty(ctx.tools, 'guard')
      await expect(compose()).rejects.toThrow(/Monitor.*tools\.guard/)
      expect(registeredTools).toHaveLength(0)
      expect(sections).toHaveLength(0)
    })
  })

  it('does not count a solo Verifier as a delegated task worker for [done]', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-reviewer',
        role: 'verifier',
        brief: 'Review only',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.markRead('api-reviewer', swarm.board.head)
      await expect(
        swarm.executeTool('coordinator', 'post_message', { to: [], text: '[done] finished' }),
      ).rejects.toThrow(/task worker|delegate|verifier/i)
    } finally {
      swarm.close()
    }
  })
})
