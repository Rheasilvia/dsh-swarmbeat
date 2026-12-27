import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import {
  buildSessionHeader,
  type SessionEvent,
  type SessionId,
  type SessionSeq,
} from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as commandsPlugin from '@host/commands'
import * as hostPlugin from '@host'
import * as toolsPlugin from '@host/tools'

interface BeatRetirementHarness {
  readonly commands: Map<string, CommandDefinition>
  readonly rootAgent: Agent
  readonly followups: unknown[]
}

function createBeatRetirementHarness(
  ctx: Context,
  ws: string,
  runtimeVersion: '0.3.0-rc.5' | '0.4.0-rc.1',
  sessionId: string,
): BeatRetirementHarness {
  const commands = new Map<string, CommandDefinition>()
  const followups: unknown[] = []

  if (runtimeVersion === '0.4.0-rc.1') {
    ctx.provide('profileContext', {
      home: ws,
      runtimeVersion,
    })
  } else {
    ctx.provide('pluginPackages', {
      resolution: {
        entries: [
          { name: '@deepseek-ai/dsh-app-boot', scope: 'installation', version: runtimeVersion },
        ],
      },
    })
  }

  ctx.provide('commands', {
    register: (def: CommandDefinition) => {
      if (commands.has(def.name)) {
        throw new Error(`duplicate command registration: ${def.name}`)
      }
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
      register: () => () => undefined,
    },
  })
  ctx.provide('sessionProjections', {
    register: async () => ({
      dispose: () => undefined,
    }),
  })
  ctx.provide('systemPrompt', {
    section: () => () => undefined,
  })

  const events: SessionEvent[] = []
  const header = buildSessionHeader(sessionId as SessionId, { cwd: ws })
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
      events.push(...added)
    },
    readonlyView() {
      return sessionData as never
    },
  }
  const session = Session.fromData(sessionData as never, { mode: 'create' })
  const rootAgent = {
    id: sessionId as SessionId,
    ctx,
    session,
    status: 'idle' as const,
    model: {
      current: () => ({ provider: 'mock', model: 'mock-fast' }),
      list: () => [],
      set: () => undefined,
    },
    followup: (msg: unknown) => {
      followups.push(msg)
    },
    on: () => () => undefined,
    steer: () => undefined,
    abort: () => undefined,
    dispose: () => undefined,
  } as unknown as Agent

  ctx.provide('agents', {
    get: (id: SessionId) => (id === rootAgent.id ? rootAgent : undefined),
    list: () => [rootAgent],
    turnBoundaryOf: () => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 0,
    }),
  })

  return { commands, rootAgent, followups }
}

describe.each(['0.3.0-rc.5', '0.4.0-rc.1'] as const)(
  '/beat retirement on DSH %s host line',
  (runtimeVersion) => {
    const dirs: string[] = []
    const contexts: Context[] = []

    afterEach(async () => {
      for (const ctx of contexts.splice(0).reverse()) {
        await ctx.fiber.dispose()
      }
      for (const dir of dirs.splice(0).reverse()) {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it('registers only /swarmit, rejects /beat in activation and Reopen, and allows a foreign plugin to register /beat cleanly', async () => {
      const root = mkdtempSync(join(tmpdir(), `swarmbeat-beat-retire-${runtimeVersion}-`))
      dirs.push(root)
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      cpSync(
        new URL('../fixtures/legacy-swarm/persisted-root/', import.meta.url),
        join(dataDir, 'persisted-root'),
        { recursive: true },
      )

      const ctx = new Context()
      contexts.push(ctx)
      const harness = createBeatRetirementHarness(ctx, ws, runtimeVersion, 'persisted-root')

      await ctx.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx.plugin(toolsPlugin)
      await ctx.plugin(commandsPlugin)

      expect([...harness.commands.keys()]).toEqual(['swarmit'])
      expect(harness.commands.get('beat')).toBeUndefined()

      const finishedBoardBefore = ctx.agySwarm.getBoard('persisted-root')
      expect(finishedBoardBefore?.finished).toBe(true)
      const headBefore = finishedBoardBefore!.head

      await expect(
        ctx.agySwarm.activateForAgent(harness.rootAgent, 'attempt reopen', 'beat' as never),
      ).rejects.toThrow(/Unsupported SwarmBeat command "beat"/)
      expect(ctx.agySwarm.getSwarm('persisted-root')).toBeNull()
      expect(harness.followups).toHaveLength(0)
      expect(ctx.agySwarm.getBoard('persisted-root')?.finished).toBe(true)
      expect(ctx.agySwarm.getBoard('persisted-root')?.head).toBe(headBefore)

      const foreignCalls: string[] = []
      const unregisterForeign = ctx.commands.register({
        name: 'beat',
        description: 'Foreign metronome plugin',
        input: { hint: '[bpm]' },
        handler: async ({ rawInput }) => {
          foreignCalls.push(rawInput)
          return { kind: 'success', text: `Metronome running at ${rawInput.trim()} BPM` }
        },
      })
      try {
        const foreignRes = await harness.commands.get('beat')!.handler({
          commandId: 'cmd-foreign-beat' as never,
          agent: harness.rootAgent,
          rawInput: '120',
          attachments: [],
          signal: new AbortController().signal,
        } as CommandInvocation)
        expect(foreignRes).toEqual({ kind: 'success', text: 'Metronome running at 120 BPM' })
        expect(foreignCalls).toEqual(['120'])
        expect(ctx.agySwarm.getSwarm('persisted-root')).toBeNull()
        expect(ctx.agySwarm.getBoard('persisted-root')?.finished).toBe(true)
        expect(ctx.agySwarm.getBoard('persisted-root')?.head).toBe(headBefore)
      } finally {
        unregisterForeign()
      }

      const reopenRes = await harness.commands.get('swarmit')!.handler({
        commandId: 'cmd-swarmit-reopen' as never,
        agent: harness.rootAgent,
        rawInput: 'resume with swarmit',
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)
      expect(reopenRes).toEqual({
        kind: 'success',
        text: 'Swarm session "persisted-root" activated.',
      })
      expect(ctx.agySwarm.getBoard('persisted-root')?.finished).toBe(false)
      expect(ctx.agySwarm.getBoard('persisted-root')?.head).toBe(headBefore + 1)
    })

    it('rejects /beat on cold start and leaves unclaimed /beat text unintercepted', async () => {
      const root = mkdtempSync(join(tmpdir(), `swarmbeat-beat-cold-${runtimeVersion}-`))
      dirs.push(root)
      const ws = join(root, 'ws')
      mkdirSync(ws, { recursive: true })

      const ctx = new Context()
      contexts.push(ctx)
      const harness = createBeatRetirementHarness(ctx, ws, runtimeVersion, 'fresh-root')

      await ctx.plugin(hostPlugin, {
        enabled: true,
        dataDir: join(root, 'data'),
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx.plugin(toolsPlugin)
      await ctx.plugin(commandsPlugin)

      expect(harness.commands.has('beat')).toBe(false)
      await expect(
        ctx.agySwarm.activateForAgent(harness.rootAgent, 'cold beat attempt', 'beat' as never),
      ).rejects.toThrow(/Unsupported SwarmBeat command "beat"/)
      expect(ctx.agySwarm.getSwarm('fresh-root')).toBeNull()
      expect(ctx.agySwarm.getBoard('fresh-root')).toBeNull()
      expect(harness.followups).toHaveLength(0)

      const appended = harness.rootAgent.session.append(
        'user/message',
        {
          id: 'msg-unclaimed-beat' as never,
          role: 'user',
          content: [{ type: 'text', text: '/beat ordinary chat message' }],
          source: { kind: 'user' },
        } as never,
        { surfaceOp: 'append' },
      )
      expect(appended.type).toBe('user/message')
      expect(ctx.agySwarm.getSwarm('fresh-root')).toBeNull()
      expect(ctx.agySwarm.getBoard('fresh-root')).toBeNull()
      expect(harness.followups).toHaveLength(0)
    })
  },
)
