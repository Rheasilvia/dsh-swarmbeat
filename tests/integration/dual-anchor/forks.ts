import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import {
  bootRealDshHost,
  createNonTmpFixtureRoot,
  extractTextBlocks,
  textTurn,
  toolCallTurn,
  type RealDshHost,
} from './runtime.ts'
import { sandboxShell } from './shell.ts'
import type { AnchorTarget, CheckRecord, PersistenceBackend, RealAgentHandle } from './types.ts'

function isMemberIdle(
  swarm: NonNullable<ReturnType<NonNullable<ReturnType<RealDshHost['swarm']>>['getSwarm']>>,
  name: string,
): boolean {
  const member = swarm.board.snapshot().members.find((m) => m.name === name)
  if (member === undefined) return false
  return member.status === 'stopped' || member.status === 'waiting'
}

async function waitForSpawnedMember(
  swarm: NonNullable<ReturnType<NonNullable<ReturnType<RealDshHost['swarm']>>['getSwarm']>>,
  name: string,
  timeoutMs = 15000,
) {
  await waitUntil(
    () => {
      const member = swarm.board.snapshot().members.find((m) => m.name === name)
      return (
        member !== undefined && member.status !== 'starting' && member.conversation_id.length > 0
      )
    },
    `${name} spawned`,
    timeoutMs,
  )
  const member = swarm.board.snapshot().members.find((m) => m.name === name)
  assert(member !== undefined && member.conversation_id.length > 0, `Missing ${name} member`)
  return member
}

async function waitUntil(
  predicate: () => boolean,
  label: string,
  timeoutMs = 15000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleep(30)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function toolResultByCallId(
  agent: RealAgentHandle,
  callId: string,
): { readonly isError: boolean; readonly text: string } | undefined {
  const events = agent.session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i] as {
      readonly type?: string
      readonly data?: {
        readonly message?: {
          readonly toolCallId?: string
          readonly isError?: boolean
          readonly content?: readonly { readonly type?: string; readonly text?: string }[]
        }
      }
    }
    if (ev.type === 'tool/result' && ev.data?.message?.toolCallId === callId) {
      const msg = ev.data.message
      const text = (msg.content ?? [])
        .filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text ?? '')
        .join('\n')
      return { isError: msg.isError === true, text }
    }
  }
  return undefined
}

async function readPersistedHeaderAndEvents(
  host: RealDshHost,
  sessionId: string,
): Promise<{
  readonly header: RealAgentHandle['session']['header']
  readonly inheritedEventCount: number
  readonly events: readonly SessionEvent[]
}> {
  const handle = await host.sessionPersistence.open(sessionId, 'read')
  try {
    const { events } = await handle.read(0)
    return {
      header: handle.header,
      inheritedEventCount: handle.inheritedEventCount,
      events,
    }
  } finally {
    await handle.close()
  }
}

async function createRootAgent(
  host: RealDshHost,
  cwd: string,
  sessionId: string,
): Promise<{ readonly agent: RealAgentHandle; dispose(): Promise<void> }> {
  return host.agents.create({
    sessionId,
    meta: { cwd },
    agentOptions: { provider: 'mock', model: 'mock-model' },
  })
}

async function runCoreForkScenarios(
  anchor: AnchorTarget,
  archivePath: string,
  checks: CheckRecord[],
): Promise<void> {
  const fixtureRoot = createNonTmpFixtureRoot(`dual-forks-${anchor.key}`)
  try {
    const repoDir = join(fixtureRoot, 'repo')
    const dshHome = join(fixtureRoot, 'dsh-home')
    const sessionsDir = join(fixtureRoot, 'sessions-jsonl')
    mkdirSync(repoDir, { recursive: true })
    writeFileSync(join(repoDir, 'fixture.txt'), 'original-readonly-fixture')

    const host = await bootRealDshHost({
      modulesDir: anchor.modulesDir,
      archivePath,
      line: anchor.line,
      runtimeVersion: anchor.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind: 'jsonl',
      swarmConfig: { maxLiveWorkers: 16 },
    })

    try {
      const rootId = `root-fork-${anchor.key}-${randomUUID().slice(0, 8)}`
      const rootHandle = await createRootAgent(host, repoDir, rootId)
      const root = rootHandle.agent

      host.llm.enqueue(root.id, textTurn('COORD_SECRET_MARKER_T1 baseline complete'))
      await host.runTurn(root, 'Record baseline COORD_SECRET_MARKER_T1 before swarm.')
      await host.flushSession(root)

      host.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) => t.includes('@cold-w Cold start control worker.')),
        textTurn('COLD_WORKER_UNIQUE_MARKER_C1 recorded on turn 1'),
      )
      host.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) => t.includes('@coord-fork Coordinator fork worker.')),
        textTurn('WORKER_SECRET_MARKER_W1 recorded on turn 1'),
      )

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'cold-w', brief: 'Cold start control worker.' },
          'call-add-cold',
        ),
      )
      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'coord-fork',
            fork: 'coordinator',
            brief: 'Coordinator fork worker.',
          },
          'call-add-coord-fork',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Coordinator spawned cold-w and coord-fork.'))

      const rootCmdDone = host.waitForTurnEnd(root, 20000)
      const cmdResult = await host.executeCommand(
        root,
        '/swarmit Verify coordinator, self, peer forks and cold start control.',
      )
      assert(cmdResult !== undefined, `Expected /swarmit handled on ${anchor.version}`)
      await rootCmdDone

      const swarm = host.swarm()?.getSwarm(root.id)
      assert(swarm !== null && swarm !== undefined, 'Expected active swarm after /swarmit')

      const coldMember = swarm.board.snapshot().members.find((m) => m.name === 'cold-w')
      const coordForkMember = swarm.board.snapshot().members.find((m) => m.name === 'coord-fork')
      assert(coldMember !== undefined, 'Missing cold-w member')
      assert(coordForkMember !== undefined, 'Missing coord-fork member')

      await waitUntil(
        () => host.llm.callsFor(coldMember.conversation_id).length >= 1,
        'cold-w call',
      )
      await waitUntil(
        () => host.llm.callsFor(coordForkMember.conversation_id).length >= 1,
        'coord-fork call',
      )
      await waitUntil(() => isMemberIdle(swarm, 'coord-fork'), 'coord-fork settled')
      await waitUntil(() => isMemberIdle(swarm, 'cold-w'), 'cold-w settled')
      await waitUntil(
        () => host.agents.get(coldMember.conversation_id) === undefined,
        'cold-w unloaded after startActivation settlement',
      )

      const coldFirstInput = extractTextBlocks(host.llm.callsFor(coldMember.conversation_id)[0]!)
      const coordForkFirstInput = extractTextBlocks(
        host.llm.callsFor(coordForkMember.conversation_id)[0]!,
      )
      assert(
        !coldFirstInput.some((text) => text.includes('COORD_SECRET_MARKER_T1')),
        'Negative Cold start control unexpectedly inherited coordinator history',
      )
      assert(
        coldFirstInput.some((text) => text.includes('@cold-w Cold start control worker.')),
        'Cold start control missing @cold-w assignment',
      )
      assert(
        coordForkFirstInput.some((text) => text.includes('COORD_SECRET_MARKER_T1')),
        'Coordinator fork missing inherited COORD_SECRET_MARKER_T1',
      )
      const coordForkPrompt = coordForkFirstInput.find(
        (text) =>
          text.includes('<fork_notice>') &&
          text.includes('</fork_notice>') &&
          text.includes("Everything before this turn is @coordinator's memory") &&
          text.includes('@coord-fork Coordinator fork worker.'),
      )
      assert(
        coordForkPrompt !== undefined,
        `Coordinator fork first input missing combined Fork Notice + Preamble + @name assignment`,
      )
      const noticePos = coordForkPrompt.indexOf('<fork_notice>')
      const preamblePos = coordForkPrompt.indexOf(
        "Everything before this turn is @coordinator's memory",
      )
      const assignPos = coordForkPrompt.indexOf('@coord-fork Coordinator fork worker.')
      assert(
        noticePos >= 0 && preamblePos > noticePos && assignPos > preamblePos,
        'Expected Fork Notice -> Fork Preamble -> @name assignment order',
      )

      const coordForkPersisted = await readPersistedHeaderAndEvents(
        host,
        coordForkMember.conversation_id,
      )
      const coordForkSeed = host.seedObservations.get(coordForkMember.conversation_id)
      assert.equal(coordForkPersisted.header.isSeeded, true)
      assert(coordForkPersisted.inheritedEventCount > 0)
      assert.equal(coordForkSeed?.parentSource?.sessionId, root.id)
      assert.equal(coordForkSeed?.parentSource?.endSeq, coordForkPersisted.inheritedEventCount)

      const coldResumeGuard: string[] = []
      const origResumeCold = host.agents.resume.bind(host.agents)
      host.agents.resume = async (resumeOptions) => {
        const id = resumeOptions['resumeSessionId']
        coldResumeGuard.push(typeof id === 'string' ? id : '')
        return origResumeCold(resumeOptions)
      }
      try {
        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'cold-fork',
              fork: 'cold-w',
              brief: 'Fork settled unloaded waiting cold worker.',
            },
            'call-add-cold-fork',
          ),
        )
        host.llm.enqueue(root.id, textTurn('Spawned cold-fork from unloaded waiting cold-w.'))
        await host.runTurn(root, 'Fork settled unloaded waiting cold-w.')
      } finally {
        host.agents.resume = origResumeCold
      }
      assert(
        !coldResumeGuard.includes(coldMember.conversation_id),
        'Forking an unloaded waiting cold worker must not call agents.resume',
      )
      assert(host.agents.get(coldMember.conversation_id) === undefined)
      const coldForkMember = await waitForSpawnedMember(swarm, 'cold-fork')
      await waitUntil(
        () => host.llm.callsFor(coldForkMember.conversation_id).length >= 1,
        'cold-fork call',
      )
      await waitUntil(() => isMemberIdle(swarm, 'cold-fork'), 'cold-fork settled')
      const coldForkFirstInput = extractTextBlocks(
        host.llm.callsFor(coldForkMember.conversation_id)[0]!,
      )
      assert(
        coldForkFirstInput.some((text) => text.includes('COLD_WORKER_UNIQUE_MARKER_C1')),
        'Fork from unloaded waiting cold-w missing persisted history',
      )
      assert(
        coldForkFirstInput.some((text) =>
          text.includes("Everything before this turn is @cold-w's memory"),
        ),
        'Fork from unloaded waiting cold-w must retain active Fork Preamble',
      )
      host.llm.enqueue(
        root.id,
        toolCallTurn('swarm', { action: 'kill', name: 'cold-fork' }, 'call-kill-cold-fork'),
      )
      host.llm.enqueue(root.id, textTurn('Cleaned up cold-fork slot.'))
      await host.runTurn(root, 'Kill cold-fork to free slot.')
      await waitUntil(
        () => host.agents.get(coldForkMember.conversation_id) === undefined,
        'cold-fork killed',
      )

      host.llm.enqueue(
        coordForkMember.conversation_id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'self-fork', fork: 'coord-fork', brief: 'Self fork worker.' },
          'call-add-self-fork',
        ),
      )
      host.llm.enqueue(
        coordForkMember.conversation_id,
        toolCallTurn('read_board', { since: 0 }, 'call-cf-read'),
      )
      host.llm.enqueue(coordForkMember.conversation_id, textTurn('Spawned self-fork cleanly.'))

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'post_message',
          { to: ['@coord-fork'], text: '@coord-fork Please spawn self-fork now.' },
          'call-wake-coord-fork',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Woke coord-fork.'))
      await host.runTurn(root, 'Wake coord-fork to spawn self-fork.')

      const selfForkMember = await waitForSpawnedMember(swarm, 'self-fork')
      await waitUntil(
        () => host.llm.callsFor(selfForkMember.conversation_id).length >= 1,
        'self-fork call',
      )
      await waitUntil(() => isMemberIdle(swarm, 'self-fork'), 'self-fork settled')
      await waitUntil(() => isMemberIdle(swarm, 'coord-fork'), 'coord-fork settled after self-fork')
      await host.agents.get(coordForkMember.conversation_id)?.whenIdle?.()
      const selfForkFirstInput = extractTextBlocks(
        host.llm.callsFor(selfForkMember.conversation_id)[0]!,
      )
      assert(
        selfForkFirstInput.some((text) => text.includes('WORKER_SECRET_MARKER_W1')),
        'Self fork missing WORKER_SECRET_MARKER_W1',
      )
      assert(
        selfForkFirstInput.some((text) => text.includes('@self-fork Self fork worker.')),
        'Self fork missing @self-fork assignment',
      )
      const selfForkPersisted = await readPersistedHeaderAndEvents(
        host,
        selfForkMember.conversation_id,
      )
      const selfForkSeed = host.seedObservations.get(selfForkMember.conversation_id)
      assert.equal(selfForkPersisted.header.parentSession, coordForkMember.conversation_id)
      assert.equal(selfForkSeed?.parentSource?.sessionId, coordForkMember.conversation_id)

      host.llm.enqueue(
        coldMember.conversation_id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'peer-fork', fork: 'coord-fork', brief: 'Peer fork worker.' },
          'call-add-peer-fork',
        ),
      )
      host.llm.enqueue(
        coldMember.conversation_id,
        toolCallTurn('read_board', { since: 0 }, 'call-cold-read'),
      )
      host.llm.enqueue(coldMember.conversation_id, textTurn('Spawned peer-fork cleanly.'))

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'post_message',
          { to: ['@cold-w'], text: '@cold-w Please spawn peer-fork from coord-fork.' },
          'call-wake-cold',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Woke cold-w.'))
      await host.runTurn(root, 'Wake cold-w to spawn peer-fork.')

      const peerForkMember = await waitForSpawnedMember(swarm, 'peer-fork')
      await waitUntil(
        () => host.llm.callsFor(peerForkMember.conversation_id).length >= 1,
        'peer-fork call',
      )
      await waitUntil(() => isMemberIdle(swarm, 'peer-fork'), 'peer-fork settled')
      const peerForkFirstInput = extractTextBlocks(
        host.llm.callsFor(peerForkMember.conversation_id)[0]!,
      )
      assert(
        peerForkFirstInput.some((text) => text.includes('WORKER_SECRET_MARKER_W1')),
        'Peer fork missing WORKER_SECRET_MARKER_W1 from coord-fork',
      )
      const peerForkPersisted = await readPersistedHeaderAndEvents(
        host,
        peerForkMember.conversation_id,
      )
      const peerForkSeed = host.seedObservations.get(peerForkMember.conversation_id)
      assert.equal(peerForkPersisted.header.parentSession, coldMember.conversation_id)
      assert.equal(peerForkSeed?.parentSource?.sessionId, coordForkMember.conversation_id)

      checks.push({
        id: `forks.${anchor.key}.coord-self-peer-and-cold-control`,
        status: 'pass',
        detail: `Verified coordinator, self, peer forks and negative cold start control through /swarmit on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          coordForkInherited: coordForkPersisted.inheritedEventCount,
          selfForkParentSource: selfForkSeed?.parentSource?.sessionId,
          peerForkCaller: peerForkPersisted.header.parentSession,
          peerForkSource: peerForkSeed?.parentSource?.sessionId,
        },
      })

      let releaseLiveSourceTurn: (() => void) | undefined
      let liveSourceEntered: (() => void) | undefined
      const liveSourceEnteredPromise = new Promise<void>((res) => {
        liveSourceEntered = res
      })
      const liveSourceHoldPromise = new Promise<void>((res) => {
        releaseLiveSourceTurn = res
      })
      try {
        host.llm.enqueue(coordForkMember.conversation_id, async () => {
          liveSourceEntered?.()
          await liveSourceHoldPromise
          return [
            { type: 'block-start', index: 0, blockType: 'text' },
            { type: 'text-delta', index: 0, text: 'Released live source turn.' },
            {
              type: 'block-end',
              index: 0,
              block: { type: 'text', text: 'Released live source turn.' },
            },
            { type: 'finish', reason: { kind: 'stop' } },
          ]
        })
        host.llm.enqueue(
          coordForkMember.conversation_id,
          toolCallTurn('read_board', { since: 0 }, 'call-cf-read-2'),
        )
        host.llm.enqueue(coordForkMember.conversation_id, textTurn('Live source finished cleanly.'))

        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'post_message',
            {
              to: ['@coord-fork'],
              text: '@coord-fork Hold live turn for queue isolation and racing cut test.',
            },
            'call-wake-cf-live',
          ),
        )
        host.llm.enqueue(root.id, textTurn('Woke coord-fork into live hold.'))
        await host.runTurn(root, 'Wake coord-fork into live turn.')
        await Promise.race([
          liveSourceEnteredPromise,
          sleep(10000).then(() => {
            throw new Error(
              `Timed out waiting for coord-fork live turn entry (calls=${String(host.llm.callsFor(coordForkMember.conversation_id).length)})`,
            )
          }),
        ])

        const liveCoordForkAgent = host.agents.get(coordForkMember.conversation_id)
        assert(liveCoordForkAgent !== undefined, 'Expected live coord-fork agent during held turn')
        liveCoordForkAgent.followup(
          host.createUserMessage({
            content: [{ type: 'text', text: 'STALE_SOURCE_QUEUED_INPUT' }],
            source: { kind: 'user' },
          }),
        )

        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'queue-iso',
              fork: 'coord-fork',
              brief: 'Verify inbox queue isolation.',
            },
            'call-add-queue-iso',
          ),
        )
        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'race',
              n: 2,
              fork: 'coord-fork',
              brief: 'Verify immutable shared cut across batch.',
            },
            'call-add-race',
          ),
        )
        host.llm.enqueue(root.id, textTurn('Spawned queue-iso and race batch.'))
        await host.runTurn(root, 'Fork live coord-fork while queued input and open turn exist.')

        const queueIsoMember = await waitForSpawnedMember(swarm, 'queue-iso')
        const race1 = await waitForSpawnedMember(swarm, 'race-1')
        const race2 = await waitForSpawnedMember(swarm, 'race-2')

        await waitUntil(
          () => host.llm.callsFor(queueIsoMember.conversation_id).length >= 1,
          'queue-iso call',
        )
        const queueIsoFirstInput = extractTextBlocks(
          host.llm.callsFor(queueIsoMember.conversation_id)[0]!,
        )
        assert(
          !queueIsoFirstInput.some((text) => text.includes('STALE_SOURCE_QUEUED_INPUT')),
          'Forked child leaked source queued inbox input',
        )
        assert.equal(
          liveCoordForkAgent.inbox?.hasPending,
          true,
          'Source inbox queued input must remain intact after child fork',
        )
        liveCoordForkAgent.inbox?.clear?.()

        const race1Persisted = await readPersistedHeaderAndEvents(host, race1.conversation_id)
        const race2Persisted = await readPersistedHeaderAndEvents(host, race2.conversation_id)
        const race1Seed = host.seedObservations.get(race1.conversation_id)
        const race2Seed = host.seedObservations.get(race2.conversation_id)
        assert.equal(
          race1Persisted.inheritedEventCount,
          race2Persisted.inheritedEventCount,
          'Batch children must share one immutable cut',
        )
        assert.equal(race1Seed?.parentSource?.endSeq, race2Seed?.parentSource?.endSeq)
        assert(
          !extractTextBlocks(host.llm.callsFor(queueIsoMember.conversation_id)[0]!).some((text) =>
            text.includes('Hold live turn for queue isolation'),
          ),
          'Open in-flight turn must be excluded from fork cut',
        )

        checks.push({
          id: `forks.${anchor.key}.queue-isolation-and-racing-cuts`,
          status: 'pass',
          detail: `Verified child.inbox.clear(), open-turn exclusion, and shared immutable batch cut on ${anchor.version}`,
          evidence: {
            dsh: anchor.version,
            childSessionId: queueIsoMember.conversation_id,
            sharedCut: race1Persisted.inheritedEventCount,
          },
        })
      } finally {
        releaseLiveSourceTurn?.()
      }
      await waitUntil(() => isMemberIdle(swarm, 'coord-fork'), 'coord-fork settled after release')

      host.llm.enqueue(
        root.id,
        toolCallTurn('swarm', { action: 'kill', name: 'self-fork' }, 'call-kill-self-fork'),
      )
      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'post_message',
          { to: [], text: '[done] Close round 1 so peer-fork stops cleanly on disk.' },
          'call-close-for-stop',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Killed self-fork and closed round 1.'))
      await host.runTurn(root, 'Kill self-fork and close round 1 to stop peer-fork on disk.')

      await waitUntil(
        () => host.agents.get(selfForkMember.conversation_id) === undefined,
        'self-fork killed',
      )
      await waitUntil(
        () =>
          swarm.board.snapshot().finished === true &&
          host.agents.get(peerForkMember.conversation_id) === undefined,
        'peer-fork stopped cleanly on disk',
      )

      const reopenDone = host.waitForTurnEnd(root, 20000)
      host.llm.enqueue(root.id, textTurn('Reopened round 2.'))
      await host.executeCommand(root, '/swarmit Reopen round 2 to fork killed and stopped sources.')
      await reopenDone

      const originalResume = host.agents.resume.bind(host.agents)
      const resumedIds: string[] = []
      host.agents.resume = async (resumeOptions) => {
        const id = resumeOptions['resumeSessionId']
        resumedIds.push(typeof id === 'string' ? id : '')
        return originalResume(resumeOptions)
      }
      try {
        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'from-killed',
              fork: 'self-fork',
              brief: 'Fork killed source via read-only persistence.',
            },
            'call-fork-killed',
          ),
        )
        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'from-stopped',
              fork: 'peer-fork',
              brief: 'Fork stopped source via read-only persistence.',
            },
            'call-fork-stopped',
          ),
        )
        host.llm.enqueue(root.id, textTurn('Forked killed and stopped sources.'))
        await host.runTurn(root, 'Fork killed self-fork and stopped peer-fork.')
      } finally {
        host.agents.resume = originalResume
      }

      assert(
        !resumedIds.includes(selfForkMember.conversation_id) &&
          !resumedIds.includes(peerForkMember.conversation_id),
        'Stopped and killed sources must never be revived to fork them',
      )
      assert(host.agents.get(selfForkMember.conversation_id) === undefined)
      assert(host.agents.get(peerForkMember.conversation_id) === undefined)

      const fromKilled = await waitForSpawnedMember(swarm, 'from-killed')
      const fromStopped = await waitForSpawnedMember(swarm, 'from-stopped')
      await waitUntil(
        () => host.llm.callsFor(fromKilled.conversation_id).length >= 1,
        'from-killed call',
      )
      await waitUntil(
        () => host.llm.callsFor(fromStopped.conversation_id).length >= 1,
        'from-stopped call',
      )
      const fromKilledInput = extractTextBlocks(host.llm.callsFor(fromKilled.conversation_id)[0]!)
      const fromStoppedInput = extractTextBlocks(host.llm.callsFor(fromStopped.conversation_id)[0]!)
      assert(
        fromKilledInput.some((text) => text.includes('WORKER_SECRET_MARKER_W1')),
        'Fork from killed source missing persisted history',
      )
      assert(
        fromKilledInput.some(
          (text) =>
            text.includes('not active') ||
            text.includes('no longer') ||
            text.includes('terminated'),
        ),
        `Fork from killed source missing inactive Fork Preamble: ${JSON.stringify(fromKilledInput.slice(-2))}`,
      )
      assert(
        fromStoppedInput.some((text) => text.includes('WORKER_SECRET_MARKER_W1')),
        'Fork from stopped source missing persisted history',
      )

      checks.push({
        id: `forks.${anchor.key}.stopped-and-killed-sources`,
        status: 'pass',
        detail: `Verified killed and stopped sources fork via read-only persistence without reviving sources on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          fromKilledSession: fromKilled.conversation_id,
          fromStoppedSession: fromStopped.conversation_id,
          revivedCount: 0,
        },
      })

      await host.setSandboxMode(root.session, 'danger-full-access')
      await host.setPermissionPreset(root.session, 'danger-full-access')

      let verifierStep = 0
      host.llm.enqueueMatch(
        (call) =>
          verifierStep === 0 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@ro-verifier Verify read-only confinement under elevated caller.'),
          ),
        async (call) => {
          verifierStep = 1
          return toolCallTurn(
            'write',
            { file_path: join(repoDir, 'verifier-escape.txt'), content: 'should-fail' },
            'call-verifier-fs-write',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          verifierStep === 1 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@ro-verifier Verify read-only confinement under elevated caller.'),
          ),
        async (call) => {
          verifierStep = 2
          return toolCallTurn(
            sandboxShell.name,
            {
              description: 'Attempt write under read-only verifier sandbox',
              command: sandboxShell.write(join(repoDir, 'verifier-shell.txt'), 'leaked'),
            },
            'call-verifier-shell-write',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          verifierStep === 2 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@ro-verifier Verify read-only confinement under elevated caller.'),
          ),
        async (call) => {
          verifierStep = 3
          return textTurn('Verifier write attempts blocked.')(call)
        },
      )

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'ro-verifier',
            role: 'verifier',
            brief: 'Verify read-only confinement under elevated caller.',
          },
          'call-add-ro-verifier',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Spawned ro-verifier.'))
      await host.runTurn(root, 'Spawn read-only verifier under danger-full-access coordinator.')
      await waitUntil(() => verifierStep >= 3, 'ro-verifier completed write denial probes')

      assert(
        !existsSync(join(repoDir, 'verifier-escape.txt')),
        'Verifier write tool escaped read-only',
      )
      assert(
        !existsSync(join(repoDir, 'verifier-shell.txt')),
        'Verifier shell tool escaped read-only',
      )
      assert.equal(readFileSync(join(repoDir, 'fixture.txt'), 'utf8'), 'original-readonly-fixture')

      await host.setSandboxMode(root.session, 'read-only')
      await host.setPermissionPreset(root.session, 'read-only')

      host.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) =>
            t.includes('@ro-worker Fork elevated peer under read-only caller.'),
          ),
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'ro-nested',
            fork: 'from-stopped',
            brief: 'Peer fork from read-only caller must downgrade elevated peer.',
          },
          'call-ro-peer-fork',
        ),
      )

      let nestedModeObserved: string | undefined
      let nestedDepthObserved: number | undefined
      host.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) =>
            t.includes('@ro-nested Peer fork from read-only caller must downgrade elevated peer.'),
          ),
        async (call) => {
          const nestedAgent = host.agents.get(call.sessionId)
          if (nestedAgent !== undefined) {
            nestedModeObserved = host.sandboxPolicy.resolve({ session: nestedAgent.session }).mode
            nestedDepthObserved = nestedAgent.session.header.delegationDepth
          }
          return textTurn('Nested read-only child verified.')(call)
        },
      )

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'ro-worker',
            brief: 'Fork elevated peer under read-only caller.',
          },
          'call-add-ro-worker',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Spawned ro-worker.'))
      await host.runTurn(root, 'Spawn read-only worker to peer-fork workspace-write peer.')

      const roNested = await waitForSpawnedMember(swarm, 'ro-nested')
      await waitUntil(
        () =>
          host.llm.callsFor(roNested.conversation_id).length >= 1 &&
          nestedModeObserved !== undefined,
        'ro-nested verified',
      )

      assert.equal(
        nestedModeObserved,
        'read-only',
        'Peer fork from read-only caller must downgrade child sandbox to read-only',
      )
      assert.equal(nestedDepthObserved, 2)

      checks.push({
        id: `forks.${anchor.key}.privilege-reduction-and-verifier-readonly`,
        status: 'pass',
        detail: `Verified Verifier read-only confinement (tool-fs + ${sandboxShell.name}), nested depth-2, and peer-fork privilege reduction on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          verifierFsBlocked: !existsSync(join(repoDir, 'verifier-escape.txt')),
          verifierShellBlocked: !existsSync(join(repoDir, 'verifier-shell.txt')),
          nestedMode: nestedModeObserved,
          nestedDepth: nestedDepthObserved,
        },
      })

      await host.setSandboxMode(root.session, 'workspace-write')
      await host.setPermissionPreset(root.session, 'workspace-write')

      const origCreate = host.agents.create.bind(host.agents)
      const origCreateFromData = host.agents.createFromData?.bind(host.agents)
      let childAttempts = 0
      const failOnSecond = () => {
        childAttempts += 1
        if (childAttempts === 2) {
          throw new Error('simulated mid-batch child creation failure')
        }
      }
      host.agents.create = async (opts) => {
        failOnSecond()
        return origCreate(opts)
      }
      if (origCreateFromData !== undefined) {
        host.agents.createFromData = async (data, opts) => {
          failOnSecond()
          return origCreateFromData(data, opts)
        }
      }

      try {
        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'batch',
              brief: 'Batch work.',
              fork: 'from-stopped',
              workspace: 'share',
              paths: ['.'],
              tasks: [
                'First task succeeds.',
                'Second task fails mid-batch.',
                'Third task remains unattempted.',
              ],
            },
            'call-partial-failure',
          ),
        )
        host.llm.enqueue(root.id, textTurn('Observed partial failure.'))
        await host.runTurn(root, 'Trigger mid-batch partial_failure and rollback.')
      } finally {
        host.agents.create = origCreate
        if (origCreateFromData !== undefined) {
          host.agents.createFromData = origCreateFromData
        }
      }

      const partialResult = toolResultByCallId(root, 'call-partial-failure')
      assert(partialResult !== undefined, 'Expected swarm partial_failure result')
      const parsedPartial = JSON.parse(partialResult.text) as {
        readonly ok?: boolean
        readonly code?: string
        readonly started?: readonly (string | { readonly name: string })[]
        readonly failed?: readonly (string | { readonly name: string })[]
        readonly unattempted?: readonly (string | { readonly name: string })[]
      }
      const extractNames = (
        list: readonly (string | { readonly name: string })[] | undefined,
      ): readonly string[] =>
        (list ?? []).map((item) => (typeof item === 'string' ? item : item.name))
      assert.equal(parsedPartial.ok, false)
      assert.equal(parsedPartial.code, 'partial_failure')
      assert.deepEqual(extractNames(parsedPartial.started), ['batch-1'])
      assert.deepEqual(extractNames(parsedPartial.failed), ['batch-2'])
      assert.deepEqual(extractNames(parsedPartial.unattempted), ['batch-3'])
      const rosterNames = swarm.board.snapshot().members.map((m) => m.name)
      assert(rosterNames.includes('batch-1'))
      assert(!rosterNames.includes('batch-2'))
      assert(!rosterNames.includes('batch-3'))

      checks.push({
        id: `forks.${anchor.key}.rollback-and-partial-failure`,
        status: 'pass',
        detail: `Verified mid-batch partial_failure with disjoint started/failed/unattempted and rollback on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          started: extractNames(parsedPartial.started),
          failed: extractNames(parsedPartial.failed),
          unattempted: extractNames(parsedPartial.unattempted),
        },
      })

      const headBeforeMismatch = swarm.board.snapshot().head
      const origCreate2 = host.agents.create.bind(host.agents)
      const origCreateFromData2 = host.agents.createFromData?.bind(host.agents)
      const throwMismatch = () => {
        const err = new Error('inherited count mismatch') as Error & { code: string }
        err.code = 'SESSION_FORK_INHERITED_COUNT_MISMATCH'
        throw err
      }
      host.agents.create = async () => throwMismatch()
      if (origCreateFromData2 !== undefined) {
        host.agents.createFromData = async () => throwMismatch()
      }
      try {
        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'mismatch-child',
              fork: 'from-stopped',
              brief: 'Must fail closed without cold start fallback.',
            },
            'call-mismatch-reject',
          ),
        )
        host.llm.enqueue(root.id, textTurn('Observed boundary rejection.'))
        await host.runTurn(root, 'Verify SESSION_FORK_INHERITED_COUNT_MISMATCH rejects cleanly.')
      } finally {
        host.agents.create = origCreate2
        if (origCreateFromData2 !== undefined) {
          host.agents.createFromData = origCreateFromData2
        }
      }
      const mismatchResult = toolResultByCallId(root, 'call-mismatch-reject')
      assert(mismatchResult !== undefined)
      const parsedMismatch = JSON.parse(mismatchResult.text) as {
        readonly ok?: boolean
        readonly code?: string
      }
      assert.equal(parsedMismatch.ok, false)
      assert.equal(parsedMismatch.code, 'fork_boundary_unsupported')
      assert.equal(
        swarm.board.snapshot().head,
        headBeforeMismatch,
        'Boundary rejection must commit zero Briefs',
      )
      assert(
        !swarm.board.snapshot().members.some((m) => m.name === 'mismatch-child'),
        'Boundary rejection must not fall back to Cold start',
      )

      checks.push({
        id: `forks.${anchor.key}.boundary-rejection-no-cold-fallback`,
        status: 'pass',
        detail: `Verified SESSION_FORK_INHERITED_COUNT_MISMATCH maps to fork_boundary_unsupported with zero starts/Briefs on ${anchor.version}`,
        evidence: { dsh: anchor.version, code: parsedMismatch.code },
      })

      await rootHandle.dispose()
    } finally {
      await host.dispose()
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

async function runRepairedForkScenario(
  anchor: AnchorTarget,
  archivePath: string,
  persistenceKind: PersistenceBackend,
  checks: CheckRecord[],
): Promise<void> {
  const fixtureRoot = createNonTmpFixtureRoot(`dual-repaired-${anchor.key}-${persistenceKind}`)
  try {
    const repoDir = join(fixtureRoot, 'repo')
    const dshHome = join(fixtureRoot, 'dsh-home')
    const sessionsDir = join(fixtureRoot, `sessions-${persistenceKind}`)
    mkdirSync(repoDir, { recursive: true })

    const host = await bootRealDshHost({
      modulesDir: anchor.modulesDir,
      archivePath,
      line: anchor.line,
      runtimeVersion: anchor.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind,
    })

    try {
      const rootId = `root-rep-${anchor.key}-${persistenceKind}-${randomUUID().slice(0, 8)}`
      const rootHandle = await createRootAgent(host, repoDir, rootId)
      const root = rootHandle.agent

      const interruptedCallId = 'tc-interrupted-repair-1'
      root.session.append('turn/start', { turn: 1 })
      root.session.append('step/start', { turn: 1, step: 1 })
      root.session.append(
        'system/message',
        {
          turn: 1,
          step: 1,
          message: host.createSystemMessage('You are an AI agent powered by DeepSeek Harness.'),
        },
        { surfaceOp: 'append' },
      )
      root.session.append(
        'user/message',
        host.createUserMessage({
          content: [{ type: 'text', text: 'REPAIRED_FORK_SOURCE_PROMPT' }],
          source: { kind: 'user' },
        }),
        { surfaceOp: 'append' },
      )
      root.session.append(
        'assistant/message',
        {
          turn: 1,
          step: 1,
          message: host.createAssistantMessage({
            source: { model: 'mock-model', provider: 'mock' },
            content: [
              {
                type: 'tool-call',
                id: interruptedCallId,
                name: 'read',
                arguments: JSON.stringify({ file_path: join(repoDir, 'missing.txt') }),
              },
            ],
          }),
          stream: [],
        },
        { surfaceOp: 'append' },
      )
      root.session.append('tool/call', {
        turn: 1,
        step: 1,
        callId: interruptedCallId,
        name: 'read',
        arguments: JSON.stringify({ file_path: join(repoDir, 'missing.txt') }),
      })
      root.session.append('turn/end', {
        turn: 1,
        reason: { kind: 'aborted', reason: { kind: 'user' } },
      })
      await host.flushSession(root)

      const preForkCount = root.session.snapshotEvents().length
      assert(preForkCount >= 5, `Expected interrupted-tool events, got ${String(preForkCount)}`)

      host.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) =>
            t.includes('@repaired-w Verify Repaired Fork standalone seed and resume.'),
          ),
        textTurn('REPAIRED_CHILD_TURN_OK'),
      )

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'repaired-w',
            fork: 'coordinator',
            brief: 'Verify Repaired Fork standalone seed and resume.',
          },
          'call-add-repaired',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Spawned repaired-w.'))

      const cmdDone = host.waitForTurnEnd(root, 20000)
      await host.executeCommand(root, '/swarmit Verify Repaired Fork on real persistence.')
      await cmdDone

      const swarm = host.swarm()?.getSwarm(root.id)
      assert(swarm !== null && swarm !== undefined)
      const addRepairedRes = toolResultByCallId(root, 'call-add-repaired')
      assert(
        addRepairedRes !== undefined && addRepairedRes.text.includes('"ok":true'),
        `Repaired Fork add failed on ${anchor.key}/${persistenceKind}: ${addRepairedRes?.text ?? 'missing tool result'}`,
      )
      const repairedMember = await waitForSpawnedMember(swarm, 'repaired-w')
      await waitUntil(
        () => host.llm.callsFor(repairedMember.conversation_id).length >= 1,
        'repaired-w first call',
      )
      await waitUntil(() => isMemberIdle(swarm, 'repaired-w'), 'repaired-w settled')

      const persisted = await readPersistedHeaderAndEvents(host, repairedMember.conversation_id)
      const repairedSeed = host.seedObservations.get(repairedMember.conversation_id)
      assert.equal(persisted.header.isSeeded, true)
      assert(
        persisted.inheritedEventCount > preForkCount,
        `Expected repaired inheritedEventCount > ${String(preForkCount)}, got ${String(persisted.inheritedEventCount)}`,
      )
      if (anchor.line === '0.4') {
        assert.equal(
          repairedSeed?.parentSource,
          undefined,
          '0.4 Repaired Fork must omit parentSource to satisfy strict storage contract',
        )
      } else {
        assert.equal(repairedSeed?.parentSource?.sessionId, root.id)
        assert(
          typeof repairedSeed?.parentSource?.endSeq === 'number' &&
            repairedSeed.parentSource.endSeq < persisted.inheritedEventCount,
          '0.3 Repaired Fork must keep shorter verbatim parentSource.endSeq',
        )
      }

      const repairedInput = extractTextBlocks(host.llm.callsFor(repairedMember.conversation_id)[0]!)
      assert(
        repairedInput.some((text) => text.includes('REPAIRED_FORK_SOURCE_PROMPT')),
        'Repaired Fork missing original source prompt in model input',
      )

      const endSeedEvent = persisted.events[persisted.inheritedEventCount] as
        | {
            readonly type?: string
            readonly seq?: SessionSeq
            readonly data?: { readonly inherited?: boolean }
          }
        | undefined
      assert.equal(endSeedEvent?.type, 'session/end-seed')
      assert.equal(endSeedEvent?.data?.inherited, true)

      host.llm.enqueue(
        repairedMember.conversation_id,
        toolCallTurn('read_board', { since: 0 }, 'call-repaired-resume-read'),
      )
      host.llm.enqueue(repairedMember.conversation_id, textTurn('REPAIRED_RESUMED_OK'))
      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'post_message',
          { to: ['@repaired-w'], text: '@repaired-w Confirm resume after Repaired Fork.' },
          'call-wake-repaired',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Woke repaired-w.'))
      await host.runTurn(root, 'Resume repaired-w via mention.')
      await waitUntil(
        () => host.llm.callsFor(repairedMember.conversation_id).length >= 2,
        'repaired-w resumed call',
      )
      await waitUntil(() => isMemberIdle(swarm, 'repaired-w'), 'repaired-w settled after resume')

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'fork-of-repaired',
            fork: 'repaired-w',
            brief: 'Verify secondary fork from Repaired Fork.',
          },
          'call-fork-of-repaired',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Spawned fork-of-repaired.'))
      await host.runTurn(root, 'Spawn fork-of-repaired from repaired-w.')

      const addSecondRes = toolResultByCallId(root, 'call-fork-of-repaired')
      assert(
        addSecondRes !== undefined && addSecondRes.text.includes('"ok":true'),
        `Second fork from Repaired Fork failed on ${anchor.key}/${persistenceKind}: ${addSecondRes?.text ?? 'missing tool result'}`,
      )
      const secondMember = await waitForSpawnedMember(swarm, 'fork-of-repaired')
      await waitUntil(
        () => host.llm.callsFor(secondMember.conversation_id).length >= 1,
        'fork-of-repaired call',
      )
      const secondInput = extractTextBlocks(host.llm.callsFor(secondMember.conversation_id)[0]!)
      assert(
        secondInput.some((text) => text.includes('REPAIRED_RESUMED_OK')),
        'Second fork from Repaired Fork missing resumed child turn history',
      )

      checks.push({
        id: `forks.${anchor.key}.repaired-fork.${persistenceKind}`,
        status: 'pass',
        detail: `Verified Repaired Fork (${persistenceKind}) + resume + subsequent fork on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          persistenceKind,
          preForkCount,
          inheritedEventCount: persisted.inheritedEventCount,
          parentSource: repairedSeed?.parentSource ?? null,
          secondForkSession: secondMember.conversation_id,
        },
      })

      await rootHandle.dispose()
    } finally {
      await host.dispose()
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

export async function runDualAnchorForkSuite(options: {
  readonly archivePath: string
  readonly anchors: readonly AnchorTarget[]
}): Promise<readonly CheckRecord[]> {
  const checks: CheckRecord[] = []
  for (const anchor of options.anchors) {
    await runCoreForkScenarios(anchor, options.archivePath, checks)
    await runRepairedForkScenario(anchor, options.archivePath, 'jsonl', checks)
    await runRepairedForkScenario(anchor, options.archivePath, 'sqlite', checks)
  }
  return checks
}
