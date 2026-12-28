import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import type { StorageMigrationService } from '@host/persistence'
import {
  bootRealDshHost,
  createNonTmpFixtureRoot,
  extractTextBlocks,
  textTurn,
  toolCallTurn,
  type RealDshHost,
} from './runtime.ts'
import type { AnchorTarget, CheckRecord, PersistenceBackend, RealAgentHandle } from './types.ts'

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

async function waitForSpawnedMember(
  swarm: NonNullable<ReturnType<NonNullable<ReturnType<RealDshHost['swarm']>>['getSwarm']>>,
  name: string,
) {
  await waitUntil(() => {
    const m = swarm.board.snapshot().members.find((item) => item.name === name)
    return m !== undefined && m.status !== 'starting' && m.conversation_id.length > 0
  }, `${name} spawned`)
  const member = swarm.board.snapshot().members.find((item) => item.name === name)
  assert(member !== undefined)
  return member
}

function isMemberIdle(
  swarm: NonNullable<ReturnType<NonNullable<ReturnType<RealDshHost['swarm']>>['getSwarm']>>,
  name: string,
): boolean {
  const member = swarm.board.snapshot().members.find((m) => m.name === name)
  return member !== undefined && (member.status === 'stopped' || member.status === 'waiting')
}

async function createRoot(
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

async function fetchJsonRoute(
  host: RealDshHost,
  path: string,
  query: string,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const handler = host.registeredRoutes.get(path)
  assert(handler !== undefined, `Expected registered route ${path}`)
  const response = await handler(new Request(`http://127.0.0.1${path}${query}`, { method: 'GET' }))
  const body: unknown = await response.json()
  return { status: response.status, body }
}

async function verifyPackagedMigration(host: RealDshHost, fromVersion: 1 | 2) {
  const service = host.ctx.get('agySwarmMigration') as StorageMigrationService
  const component = 'upgrade_probe'
  const init = (db: DatabaseSync) => {
    db.exec(
      'CREATE TABLE upgrade_probe(rev INTEGER NOT NULL) STRICT; INSERT INTO upgrade_probe VALUES(1)',
    )
  }
  if (fromVersion === 1) {
    service.registerSqliteComponent({ component, targetVersion: 1, init })
    const seeded = await service.migration.ensureSqliteComponent(component, 'write')
    assert.equal(seeded.status, 'initialized')
  }
  const targetVersion = fromVersion + 1
  let steps = 0
  service.registerSqliteComponent({
    component,
    init,
    targetVersion,
    verifyTables: [component],
    steps: [
      {
        fromVersion,
        toVersion: targetVersion,
        migrate: async (db) => {
          steps++
          await Promise.resolve()
          assert(db.isTransaction)
          assert.equal(
            db.prepare('UPDATE upgrade_probe SET rev=rev+1 WHERE rev=?').run(fromVersion).changes,
            1,
          )
        },
      },
    ],
    validate: (db) => {
      assert.equal(db.prepare('SELECT rev FROM upgrade_probe').get()?.['rev'], targetVersion)
      assert.equal(
        db.prepare('SELECT version FROM swarmbeat_schema WHERE component=?').get(component)?.[
          'version'
        ],
        targetVersion,
      )
    },
  })
  const upgraded = await service.migration.ensureSqliteComponent(component, 'check')
  assert.equal(upgraded.status, 'migrated')
  assert.equal(upgraded.version, targetVersion)
  assert.equal((await service.migration.ensureSqliteComponent(component, 'check')).status, 'ready')
  assert.equal(steps, 1)
}

async function runInPlaceBackendUpgrade(options: {
  readonly rc3: AnchorTarget
  readonly rc4: AnchorTarget
  readonly archivePath: string
  readonly persistenceKind: PersistenceBackend
  readonly checks: CheckRecord[]
}): Promise<void> {
  const { rc3, rc4, archivePath, persistenceKind, checks } = options
  const fixtureRoot = createNonTmpFixtureRoot(`dual-upgrade-${persistenceKind}`)
  try {
    const repoDir = join(fixtureRoot, 'repo')
    const dshHome = join(fixtureRoot, 'dsh-home')
    const sessionsDir = join(fixtureRoot, `sessions-${persistenceKind}`)
    mkdirSync(repoDir, { recursive: true })

    const openRootId = `upg-open-${persistenceKind}-${randomUUID().slice(0, 8)}`
    const finishedRootId = `upg-fin-${persistenceKind}-${randomUUID().slice(0, 8)}`
    let repairedSessionId = ''
    let repairedWorkspace = ''
    let openBoardDir = ''
    let openHeadBeforeUpgrade = 0
    let finishedBoardDir = ''
    let finishedClosingSeq = 0
    let finishedLogBytesBefore = 0
    let finishedOpeningSeq = 0
    let finishedTurnNumber = 0
    let finishedCreatedAt = 0

    const host03 = await bootRealDshHost({
      modulesDir: rc3.modulesDir,
      archivePath,
      line: rc3.line,
      runtimeVersion: rc3.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind,
    })
    try {
      await verifyPackagedMigration(host03, 1)
      const openHandle = await createRoot(host03, repoDir, openRootId)
      const openRoot = openHandle.agent
      host03.llm.enqueue(openRoot.id, textTurn('Coordinator Turn 1 ready for fork.'))
      await host03.runTurn(openRoot, 'Prepare coordinator Turn 1 before swarmit.')

      let releasePausedTurn: (() => void) | undefined
      const pausedEntered = new Promise<void>((resolve) => {
        host03.llm.enqueueMatch(
          (call) =>
            extractTextBlocks(call).some((t) =>
              t.includes('@paused-u Worker to manually pause before upgrade.'),
            ),
          async () => {
            resolve()
            await new Promise<void>((done) => {
              releasePausedTurn = done
              setTimeout(done, 8000)
            })
            return [{ type: 'text', text: 'PAUSED_WORKER_FALLBACK' }]
          },
        )
      })
      host03.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) =>
            t.includes('@src-w Source worker for repaired fork.'),
          ),
        textTurn('SRC_W_TURN_1_OK'),
      )
      host03.llm.enqueue(
        openRoot.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'src-w',
            fork: 'coordinator',
            brief: 'Source worker for repaired fork.',
          },
          'call-upg-src-w',
        ),
      )
      host03.llm.enqueue(
        openRoot.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'paused-u',
            brief: 'Worker to manually pause before upgrade.',
          },
          'call-upg-paused',
        ),
      )
      host03.llm.enqueue(openRoot.id, textTurn('Open board initialized on 0.3.'))

      try {
        const openCmdDone = host03.waitForTurnEnd(openRoot, 20000)
        await host03.executeCommand(
          openRoot,
          '/swarmit Create open board with source and paused workers on 0.3.',
        )
        await openCmdDone

        const openSwarm = host03.swarm()?.getSwarm(openRoot.id)
        assert(openSwarm !== null && openSwarm !== undefined)
        const srcMember = await waitForSpawnedMember(openSwarm, 'src-w')
        await waitForSpawnedMember(openSwarm, 'paused-u')
        await waitUntil(
          () => host03.llm.callsFor(srcMember.conversation_id).length >= 1,
          'src-w turn 1',
        )
        await waitUntil(() => isMemberIdle(openSwarm, 'src-w'), 'src-w idle')
        await pausedEntered

        const srcAgent = host03.agents.get(srcMember.conversation_id)
        assert(srcAgent !== undefined, 'Expected live resident src-w agent on 0.3')
        const existingTurnStarts = srcAgent.session
          .snapshotEvents()
          .filter((ev) => (ev as { readonly type?: string }).type === 'turn/start').length
        const nextTurn = existingTurnStarts + 1
        const callId = 'tc-upg-repair-1'
        srcAgent.session.append('turn/start', { turn: nextTurn })
        srcAgent.session.append('step/start', { turn: nextTurn, step: 1 })
        srcAgent.session.append(
          'user/message',
          host03.createUserMessage({
            content: [{ type: 'text', text: 'UPGRADE_REPAIRED_PROMPT_03' }],
            source: { kind: 'user' },
          }),
          { surfaceOp: 'append' },
        )
        srcAgent.session.append(
          'assistant/message',
          {
            turn: nextTurn,
            step: 1,
            message: host03.createAssistantMessage({
              source: { model: 'mock-model', provider: 'mock' },
              content: [
                {
                  type: 'tool-call',
                  id: callId,
                  name: 'read',
                  arguments: JSON.stringify({ file_path: join(repoDir, 'missing.txt') }),
                },
              ],
            }),
            stream: [],
          },
          { surfaceOp: 'append' },
        )
        srcAgent.session.append('tool/call', {
          turn: nextTurn,
          step: 1,
          callId,
          name: 'read',
          arguments: JSON.stringify({ file_path: join(repoDir, 'missing.txt') }),
        })
        srcAgent.session.append('turn/end', {
          turn: nextTurn,
          reason: { kind: 'aborted', reason: { kind: 'user' } },
        })
        await host03.flushSession(srcAgent)

        host03.llm.enqueueMatch(
          (call) =>
            extractTextBlocks(call).some((t) => t.includes('@repaired-u Upgrade repaired worker.')),
          textTurn('REPAIRED_03_MEMORY_MARKER'),
        )
        host03.llm.enqueue(
          openRoot.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'repaired-u',
              fork: 'src-w',
              workspace: 'share',
              paths: ['.'],
              brief: 'Upgrade repaired worker.',
            },
            'call-upg-repaired',
          ),
        )
        const interruptInstruction = 'Hold pause across upgrade.'
        host03.llm.enqueue(
          openRoot.id,
          toolCallTurn(
            'swarm',
            { action: 'interrupt', name: 'paused-u', instruction: interruptInstruction },
            'call-upg-interrupt',
          ),
        )
        host03.llm.enqueue(openRoot.id, textTurn('Spawned repaired-u and paused paused-u on 0.3.'))
        await host03.runTurn(openRoot, interruptInstruction)

        const repairedToolResult = openRoot.session.snapshotEvents().find((ev) => {
          const record = ev as {
            readonly type?: string
            readonly data?: {
              readonly message?: { readonly source?: { readonly callId?: string } }
            }
          }
          return (
            record.type === 'tool/result' &&
            record.data?.message?.source?.callId === 'call-upg-repaired'
          )
        })
        assert(
          JSON.stringify(repairedToolResult ?? {}).includes('\\"ok\\":true'),
          `Repaired fork add failed on 0.3 (${persistenceKind}): ${JSON.stringify(repairedToolResult)}`,
        )

        const repairedMember = await waitForSpawnedMember(openSwarm, 'repaired-u')
        repairedSessionId = repairedMember.conversation_id
        assert(repairedMember.workspace?.kind === 'share' && repairedMember.workspace.owned)
        repairedWorkspace = repairedMember.workspace.path
        assert.notEqual(repairedWorkspace, repoDir)
        const repairedSeed03 = host03.seedObservations.get(repairedSessionId)
        assert(
          repairedSeed03?.parentSource !== undefined &&
            typeof repairedSeed03.inheritedEventCount === 'number' &&
            repairedSeed03.parentSource.endSeq < repairedSeed03.inheritedEventCount,
          'Expected repaired-u on 0.3 to be a Repaired Fork with shorter parentSource.endSeq',
        )
        await waitUntil(
          () => host03.llm.callsFor(repairedSessionId).length >= 1,
          'repaired-u turn 1',
        )
        await waitUntil(() => isMemberIdle(openSwarm, 'repaired-u'), 'repaired-u idle')
        await host03.flushSession(openRoot)
        const repairedAgent03 = host03.agents.get(repairedSessionId)
        if (repairedAgent03 !== undefined) await host03.flushSession(repairedAgent03)

        openBoardDir = join(dshHome, 'agy-swarm', openRoot.id)
        openHeadBeforeUpgrade = openSwarm.board.snapshot().head
        assert(openHeadBeforeUpgrade >= 2)
      } finally {
        releasePausedTurn?.()
      }

      const finHandle = await createRoot(host03, repoDir, finishedRootId)
      const finRoot = finHandle.agent
      host03.llm.enqueueMatch(
        (call) => extractTextBlocks(call).some((t) => t.includes('@fin-w Finish round 1 on 0.3.')),
        toolCallTurn(
          'post_message',
          { to: ['@coordinator'], text: '@coordinator [done] Fin worker complete.' },
          'call-fin-w-done',
        ),
      )
      host03.llm.enqueue(
        finRoot.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'fin-w', brief: 'Finish round 1 on 0.3.' },
          'call-add-fin-w',
        ),
      )
      host03.llm.enqueue(finRoot.id, textTurn('Delegated to fin-w.'))
      const finCmdDone = host03.waitForTurnEnd(finRoot, 20000)
      await host03.executeCommand(finRoot, '/swarmit Finish board on 0.3 before upgrade.')
      await finCmdDone

      const finSwarm = host03.swarm()?.getSwarm(finRoot.id)
      assert(finSwarm !== null && finSwarm !== undefined)
      await waitUntil(
        () => finSwarm.board.posts().some((post) => post.text.includes('Fin worker complete.')),
        'fin-w completed on 0.3',
      )

      host03.llm.enqueue(finRoot.id, toolCallTurn('read_board', { since: 0 }, 'call-fin-read'))
      host03.llm.enqueue(
        finRoot.id,
        toolCallTurn(
          'post_message',
          { to: [], text: '[done] Closed on 0.3 before upgrade.' },
          'call-fin-close',
        ),
      )
      host03.llm.enqueue(finRoot.id, textTurn('Finished on 0.3.'))
      await host03.runTurn(finRoot, 'Close finished board on 0.3.')
      await host03.flushSession(finRoot)

      assert.equal(finSwarm.board.snapshot().finished, true)
      finishedClosingSeq = finSwarm.board.snapshot().head
      finishedBoardDir = join(dshHome, 'agy-swarm', finRoot.id)
      finishedCreatedAt = finRoot.session.header.createdAt ?? 0
      const turnStarts = finRoot.session
        .snapshotEvents()
        .filter((ev) => (ev as { readonly type?: string }).type === 'turn/start')
      const lastTurnStart = turnStarts.at(-1) as
        { readonly seq?: number; readonly data?: { readonly turn?: number } } | undefined
      finishedOpeningSeq = Number(lastTurnStart?.seq ?? 0)
      finishedTurnNumber = Number(lastTurnStart?.data?.turn ?? 1)

      const turnCheck03 = await fetchJsonRoute(
        host03,
        '/api/agy-swarm/turns',
        `?swarmId=${encodeURIComponent(finRoot.id)}&sessionCreatedAt=${String(finishedCreatedAt)}&turns=${String(finishedTurnNumber)}:${String(finishedOpeningSeq)}`,
      )
      assert.equal(turnCheck03.status, 200)

      await openHandle.dispose()
      await finHandle.dispose()
    } finally {
      await host03.dispose()
    }

    const runtimeJsonPath = join(openBoardDir, 'runtime.json')
    const rawRuntime = JSON.parse(readFileSync(runtimeJsonPath, 'utf8')) as {
      readonly members?: Record<string, { manual_pause?: { state: string } }>
    }
    if (rawRuntime.members?.['paused-u']?.manual_pause !== undefined) {
      rawRuntime.members['paused-u'].manual_pause.state = 'stopping'
      writeFileSync(runtimeJsonPath, JSON.stringify(rawRuntime, null, 2))
    }

    const finishedBoardLogPath = join(finishedBoardDir, 'board.jsonl')
    assert(existsSync(finishedBoardLogPath), 'Expected finished board.jsonl on disk')
    finishedLogBytesBefore = readFileSync(finishedBoardLogPath).length

    const host04 = await bootRealDshHost({
      modulesDir: rc4.modulesDir,
      archivePath,
      line: rc4.line,
      runtimeVersion: rc4.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind,
    })
    try {
      await verifyPackagedMigration(host04, 2)
      const histSnap = await fetchJsonRoute(
        host04,
        '/api/agy-swarm/snapshot',
        `?swarmId=${encodeURIComponent(finishedRootId)}`,
      )
      assert.equal(histSnap.status, 200)
      const histBody = histSnap.body as { readonly finished?: boolean; readonly head?: number }
      assert.equal(histBody.finished, true)
      assert.equal(
        histBody.head,
        finishedClosingSeq,
        'Historical Finished Board view after 0.3->0.4 upgrade must stay at closing seq',
      )
      assert.equal(
        readFileSync(finishedBoardLogPath).length,
        finishedLogBytesBefore,
        'Historical Finished Board view must not write to board.jsonl',
      )

      const turnCheck04 = await fetchJsonRoute(
        host04,
        '/api/agy-swarm/turns',
        `?swarmId=${encodeURIComponent(finishedRootId)}&sessionCreatedAt=${String(finishedCreatedAt)}&turns=${String(finishedTurnNumber)}:${String(finishedOpeningSeq)}`,
      )
      assert.equal(turnCheck04.status, 200)
      const turnBody04 = turnCheck04.body as {
        readonly turns?: Record<
          string,
          { readonly finished?: boolean; readonly hasWorkers?: boolean }
        >
      }
      const turnKey = `${String(finishedTurnNumber)}:${String(finishedOpeningSeq)}`
      assert.equal(turnBody04.turns?.[turnKey]?.finished, true)
      assert.equal(turnBody04.turns?.[turnKey]?.hasWorkers, true)

      const resumedFinHandle = await host04.agents.resume({ resumeSessionId: finishedRootId })
      const resumedFinRoot = resumedFinHandle.agent
      host04.llm.enqueue(resumedFinRoot.id, textTurn('Ordinary follow-up on 0.4 after upgrade.'))
      await host04.runTurn(resumedFinRoot, 'Ordinary prompt on upgraded Finished Board.')
      assert.equal(
        readFileSync(finishedBoardLogPath).length,
        finishedLogBytesBefore,
        'Resuming a Finished Board without /swarmit must keep closing seq untouched',
      )

      host04.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) =>
            t.includes('@fin-w2 Complete reopened round on 0.4.'),
          ),
        toolCallTurn(
          'post_message',
          { to: ['@coordinator'], text: '@coordinator [done] Reopened 0.4 round done.' },
          'call-fin-w2-done',
        ),
      )
      host04.llm.enqueue(
        resumedFinRoot.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'fin-w2', brief: 'Complete reopened round on 0.4.' },
          'call-add-fin-w2',
        ),
      )
      host04.llm.enqueue(resumedFinRoot.id, textTurn('Reopened finished board on 0.4.'))
      const reopenFinDone = host04.waitForTurnEnd(resumedFinRoot, 20000)
      await host04.executeCommand(resumedFinRoot, '/swarmit Reopen finished board on 0.4.')
      await reopenFinDone

      const reopenedFinSwarm = host04.swarm()?.getSwarm(finishedRootId)
      assert(reopenedFinSwarm !== null && reopenedFinSwarm !== undefined)
      const reopenedEntries = reopenedFinSwarm.board
        .posts()
        .filter((post) => post.text.includes('[reopened]'))
      assert.equal(reopenedEntries.length, 1)
      assert.equal(reopenedEntries[0]?.seq, finishedClosingSeq + 1)

      await waitUntil(
        () =>
          reopenedFinSwarm.board
            .posts()
            .some((post) => post.text.includes('Reopened 0.4 round done.')),
        'fin-w2 completed on 0.4',
      )
      host04.llm.enqueue(
        resumedFinRoot.id,
        toolCallTurn('read_board', { since: finishedClosingSeq }, 'call-fin-r2-read'),
      )
      host04.llm.enqueue(
        resumedFinRoot.id,
        toolCallTurn(
          'post_message',
          { to: [], text: '[done] Reopened round closed on 0.4.' },
          'call-fin-r2-close',
        ),
      )
      host04.llm.enqueue(resumedFinRoot.id, textTurn('Closed round 2 on 0.4.'))
      await host04.runTurn(resumedFinRoot, 'Close reopened round on 0.4.')
      assert.equal(reopenedFinSwarm.board.snapshot().finished, true)

      host04.workspaceRegistry.storeEnv('env-upgrade', [repoDir])
      host04.workspaceRegistry.accountSession(openRootId, 'env-upgrade')
      const resumedOpenHandle = await host04.agents.resume({ resumeSessionId: openRootId })
      const resumedOpenRoot = resumedOpenHandle.agent
      await waitUntil(
        () => host04.swarm()?.getSwarm(openRootId) !== null,
        'open swarm recovered on 0.4',
      )
      const recoveredOpenSwarm = host04.swarm()?.getSwarm(openRootId)
      assert(recoveredOpenSwarm !== null && recoveredOpenSwarm !== undefined)
      assert.equal(recoveredOpenSwarm.board.snapshot().finished, false)
      assert.equal(recoveredOpenSwarm.board.snapshot().head, openHeadBeforeUpgrade)

      const recoveredRuntime = JSON.parse(readFileSync(runtimeJsonPath, 'utf8')) as {
        readonly members?: Record<string, { manual_pause?: { state: string } }>
      }
      assert.equal(
        recoveredRuntime.members?.['paused-u']?.manual_pause?.state,
        'unconfirmed',
        'Manual pause stopping state must transition to unconfirmed on 0.4 recovery',
      )

      const resumeObserved: string[] = []
      const origResume04 = host04.agents.resume.bind(host04.agents)
      host04.agents.resume = async (resumeOpts) => {
        const id = resumeOpts['resumeSessionId']
        resumeObserved.push(typeof id === 'string' ? id : '')
        return origResume04(resumeOpts)
      }
      try {
        host04.llm.enqueue(
          repairedSessionId,
          toolCallTurn('read_board', { since: 0 }, 'call-repaired-04-read'),
        )
        host04.llm.enqueue(repairedSessionId, textTurn('REPAIRED_RESUMED_ON_04_MARKER'))
        host04.llm.enqueue(
          resumedOpenRoot.id,
          toolCallTurn(
            'post_message',
            { to: ['@repaired-u'], text: '@repaired-u Resume after 0.3->0.4 upgrade.' },
            'call-wake-repaired-04',
          ),
        )
        host04.llm.enqueue(resumedOpenRoot.id, textTurn('Woke repaired-u on 0.4.'))
        await host04.runTurn(resumedOpenRoot, 'Wake repaired-u on 0.4.')
        await waitUntil(() => {
          const failure = recoveredOpenSwarm.board
            .posts()
            .find(
              (post) =>
                post.seq > openHeadBeforeUpgrade && post.text.includes('[error] repaired-u'),
            )
          assert(!failure, failure?.text)
          return host04.llm.callsFor(repairedSessionId).length >= 1
        }, 'repaired-u resumed turn on 0.4')
        await waitUntil(
          () => isMemberIdle(recoveredOpenSwarm, 'repaired-u'),
          'repaired-u idle on 0.4',
        )
        const resumed = host04.agents.get(repairedSessionId)
        assert(resumed)
        await resumed.whenIdle?.()
        const policy = host04.sandboxPolicy.resolve({ session: resumed.session })
        assert.equal(host04.workingDirectory.get(resumed.session), repairedWorkspace)
        assert.equal(policy.workspaceRoot, repairedWorkspace)
        assert.deepEqual(policy.additionalWritableRoots ?? [], [])
        const events = resumed.session.snapshotEvents()
        const environment = events.findLast(
          (event: { readonly type: string }) => event.type === 'environment/change',
        )
        assert(
          environment && 'id' in environment.data && environment.data.id === 'env-upgrade',
          'Resumed worker did not follow the single-directory environment of its creator',
        )
        const end = events.findLast((event) => event.type === 'turn/end')
        assert.equal(end?.data.reason.kind, 'completed')
      } finally {
        host04.agents.resume = origResume04
      }
      assert(
        resumeObserved.includes(repairedSessionId),
        'Prior Repaired Fork must resume through agents.resume on 0.4',
      )
      assert(
        !host04.seedObservations.has(repairedSessionId),
        'Resumed Repaired Fork must never be recreated from a new seed on 0.4',
      )

      host04.llm.enqueue(
        resumedOpenRoot.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'fork-on-04',
            fork: 'repaired-u',
            brief: 'Fork prior Repaired Fork after 0.3->0.4 upgrade.',
          },
          'call-fork-on-04',
        ),
      )
      host04.llm.enqueue(resumedOpenRoot.id, textTurn('Spawned fork-on-04.'))
      await host04.runTurn(resumedOpenRoot, 'Spawn fork-on-04 from upgraded repaired-u.')

      const forkOn04 = await waitForSpawnedMember(recoveredOpenSwarm, 'fork-on-04')
      await waitUntil(
        () => host04.llm.callsFor(forkOn04.conversation_id).length >= 1,
        'fork-on-04 call',
      )
      const forkOn04Input = extractTextBlocks(host04.llm.callsFor(forkOn04.conversation_id)[0]!)
      assert(
        forkOn04Input.some((text) => text.includes('REPAIRED_RESUMED_ON_04_MARKER')),
        'Subsequent fork on 0.4 missing resumed Repaired Fork history',
      )

      checks.push({
        id: `upgrade.inplace-03-to-04.${persistenceKind}`,
        status: 'pass',
        detail: `Verified in-place 0.3.0-rc.5 -> 0.4.0-rc.1 upgrade (${persistenceKind}, no reinstall): open board, stopping->unconfirmed pause, Repaired Fork resume + new 0.4 fork, Turn Index, and Finished Board seq preservation + Reopen`,
        evidence: {
          fromDsh: rc3.version,
          toDsh: rc4.version,
          persistenceKind,
          manualPauseAfterUpgrade: recoveredRuntime.members?.['paused-u']?.manual_pause?.state,
          repairedForkResumedViaAgentsResume: true,
          isolatedShareResumedInSingleDirectoryEnvironment: true,
          packagedSqliteMigrationProbe: [1, 2, 3],
          forkOn04Session: forkOn04.conversation_id,
          finishedClosingSeq,
          reopenedAtSeq: reopenedEntries[0]?.seq,
          turnIndexVerified: true,
        },
      })

      await resumedFinHandle.dispose()
      await resumedOpenHandle.dispose()
    } finally {
      await host04.dispose()
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

async function runLegacyV032Upgrade(options: {
  readonly rc3: AnchorTarget
  readonly rc4: AnchorTarget
  readonly legacyArchivePath: string
  readonly candidateArchivePath: string
  readonly checks: CheckRecord[]
}): Promise<void> {
  const { rc3, rc4, legacyArchivePath, candidateArchivePath, checks } = options
  const fixtureRoot = createNonTmpFixtureRoot('dual-upgrade-legacy-v032')
  try {
    const repoDir = join(fixtureRoot, 'repo')
    const dshHome = join(fixtureRoot, 'dsh-home')
    const sessionsDir = join(fixtureRoot, 'sessions-jsonl')
    mkdirSync(repoDir, { recursive: true })

    const legacyRootId = `upg-v032-${randomUUID().slice(0, 8)}`
    let closingSeq = 0
    let legacyRecordCountBefore = 0
    let boardLogBytesBefore = 0

    const host03Legacy = await bootRealDshHost({
      modulesDir: rc3.modulesDir,
      archivePath: legacyArchivePath,
      line: rc3.line,
      runtimeVersion: rc3.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind: 'jsonl',
    })
    try {
      const rootHandle = await createRoot(host03Legacy, repoDir, legacyRootId)
      const root = rootHandle.agent

      host03Legacy.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) => t.includes('@leg-w Historical v0.3.2 worker.')),
        toolCallTurn(
          'post_message',
          { text: '@coordinator [done] Legacy v0.3.2 worker done.' },
          'call-leg-w-done',
        ),
      )
      host03Legacy.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'leg-w', brief: 'Historical v0.3.2 worker.' },
          'call-add-leg-w',
        ),
      )
      host03Legacy.llm.enqueue(root.id, textTurn('Legacy v0.3.2 worker added.'))

      const cmdDone = host03Legacy.waitForTurnEnd(root, 20000)
      await host03Legacy.executeCommand(
        root,
        '/swarmit Generate real v0.3.2 historical swarm data.',
      )
      await cmdDone

      const legacySwarm = host03Legacy.swarm()?.getSwarm(root.id)
      assert(legacySwarm !== null && legacySwarm !== undefined)
      await waitUntil(
        () =>
          legacySwarm.board
            .posts()
            .some((post) => post.text.includes('Legacy v0.3.2 worker done.')),
        'legacy v0.3.2 worker done',
      )

      host03Legacy.llm.enqueue(root.id, toolCallTurn('read_board', { since: 0 }, 'call-leg-read'))
      host03Legacy.llm.enqueue(
        root.id,
        toolCallTurn(
          'post_message',
          { text: '[done] Closed by SwarmBeat v0.3.2.' },
          'call-leg-close',
        ),
      )
      host03Legacy.llm.enqueue(root.id, textTurn('Legacy v0.3.2 swarm closed.'))
      await host03Legacy.runTurn(root, 'Close v0.3.2 swarm.')
      await host03Legacy.flushSession(root)

      assert.equal(legacySwarm.board.snapshot().finished, true)
      closingSeq = legacySwarm.board.snapshot().head
      legacyRecordCountBefore = root.session
        .snapshotEvents()
        .filter((ev) => (ev as { readonly type?: string }).type === 'plugin:agy-swarm/state').length
      assert(
        legacyRecordCountBefore >= 1,
        `Expected real SwarmBeat v0.3.2 to emit plugin:agy-swarm/state records, got ${String(legacyRecordCountBefore)}`,
      )
      boardLogBytesBefore = readFileSync(join(dshHome, 'agy-swarm', root.id, 'board.jsonl')).length
      await rootHandle.dispose()
    } finally {
      await host03Legacy.dispose()
    }

    const host04Candidate = await bootRealDshHost({
      modulesDir: rc4.modulesDir,
      archivePath: candidateArchivePath,
      line: rc4.line,
      runtimeVersion: rc4.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind: 'jsonl',
    })
    try {
      const snap = await fetchJsonRoute(
        host04Candidate,
        '/api/agy-swarm/snapshot',
        `?swarmId=${encodeURIComponent(legacyRootId)}`,
      )
      assert.equal(snap.status, 200)
      const body = snap.body as { readonly finished?: boolean; readonly head?: number }
      assert.equal(body.finished, true)
      assert.equal(body.head, closingSeq)
      assert.equal(
        readFileSync(join(dshHome, 'agy-swarm', legacyRootId, 'board.jsonl')).length,
        boardLogBytesBefore,
      )

      const persistedHandle = await host04Candidate.sessionPersistence.open(legacyRootId, 'read')
      let legacyRecordsAfter = 0
      try {
        const { events } = await persistedHandle.read(0)
        legacyRecordsAfter = events.filter(
          (ev) => (ev as { readonly type?: string }).type === 'plugin:agy-swarm/state',
        ).length
      } finally {
        await persistedHandle.close()
      }
      assert.equal(
        legacyRecordsAfter,
        legacyRecordCountBefore,
        'Candidate on 0.4 must preserve legacy plugin:agy-swarm/state records untouched',
      )

      const resumedHandle = await host04Candidate.agents.resume({ resumeSessionId: legacyRootId })
      const resumedRoot = resumedHandle.agent
      host04Candidate.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) => t.includes('@leg-w2 Reopened legacy v0.3.2 worker.')),
        toolCallTurn(
          'post_message',
          { to: ['@coordinator'], text: '@coordinator [done] Legacy reopen complete.' },
          'call-leg-w2-done',
        ),
      )
      host04Candidate.llm.enqueue(
        resumedRoot.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'leg-w2', brief: 'Reopened legacy v0.3.2 worker.' },
          'call-add-leg-w2',
        ),
      )
      host04Candidate.llm.enqueue(resumedRoot.id, textTurn('Reopened legacy v0.3.2 board on 0.4.'))
      const reopenDone = host04Candidate.waitForTurnEnd(resumedRoot, 20000)
      await host04Candidate.executeCommand(
        resumedRoot,
        '/swarmit Reopen legacy v0.3.2 board on 0.4.',
      )
      await reopenDone

      const reopenedSwarm = host04Candidate.swarm()?.getSwarm(legacyRootId)
      assert(reopenedSwarm !== null && reopenedSwarm !== undefined)
      const reopenedEntries = reopenedSwarm.board
        .posts()
        .filter((post) => post.text.includes('[reopened]'))
      assert.equal(reopenedEntries.length, 1)
      assert.equal(reopenedEntries[0]?.seq, closingSeq + 1)

      const legacyRecordsPostReopen = resumedRoot.session
        .snapshotEvents()
        .filter((ev) => (ev as { readonly type?: string }).type === 'plugin:agy-swarm/state').length
      assert.equal(
        legacyRecordsPostReopen,
        legacyRecordCountBefore,
        'Candidate must NEVER write new plugin:agy-swarm/state records on Reopen',
      )

      checks.push({
        id: 'upgrade.legacy-v0.3.2-to-candidate-0.4',
        status: 'pass',
        detail: `Verified real SwarmBeat v0.3.2 historical board + ${String(legacyRecordCountBefore)} legacy plugin:agy-swarm/state record(s) upgraded cleanly to candidate on ${rc4.version}`,
        evidence: {
          fromPlugin: 'dsh-swarmbeat@0.3.2 (tag v0.3.2)',
          fromDsh: rc3.version,
          toDsh: rc4.version,
          legacyPluginRecordsPreserved: legacyRecordCountBefore,
          newLegacyRecordsWritten: 0,
          closingSeq,
          reopenedAtSeq: reopenedEntries[0]?.seq,
        },
      })

      await resumedHandle.dispose()
    } finally {
      await host04Candidate.dispose()
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

export async function runBackendUpgradeSuite(options: {
  readonly rc3: AnchorTarget
  readonly rc4: AnchorTarget
  readonly archivePath: string
  readonly legacyV032ArchivePath: string
}): Promise<readonly CheckRecord[]> {
  const checks: CheckRecord[] = []
  await runInPlaceBackendUpgrade({
    rc3: options.rc3,
    rc4: options.rc4,
    archivePath: options.archivePath,
    persistenceKind: 'jsonl',
    checks,
  })
  await runInPlaceBackendUpgrade({
    rc3: options.rc3,
    rc4: options.rc4,
    archivePath: options.archivePath,
    persistenceKind: 'sqlite',
    checks,
  })
  await runLegacyV032Upgrade({
    rc3: options.rc3,
    rc4: options.rc4,
    legacyArchivePath: options.legacyV032ArchivePath,
    candidateArchivePath: options.archivePath,
    checks,
  })
  return checks
}
