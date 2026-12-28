import { mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn()
})

function setupBoard() {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'swarmbeat-t03-'))
  const dir = join(workspaceRoot, 'board')
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const mount = () => {
    const adapter = new ScriptedSwarmAdapter({
      workspaceRoot,
      swarmDir: dir,
      models: ['mock-fast'],
    })
    const swarm = new SwarmOrchestrator({ dir, swarmId: 'stage-idemp', workspaceRoot, adapter })
    cleanups.push(() => swarm.close())
    swarm.ensureCoordinator({ model: 'mock-fast' })
    const task = (op: string, payload: Record<string, unknown>, actor = 'coordinator') =>
      swarm.executeTool(actor, 'swarm', {
        action: 'task',
        task_op: op,
        payload: JSON.stringify(payload),
      }) as Promise<{
        readonly ok: true
        readonly submission?: { readonly id: string }
      }>
    const finish = (key = 'close-t03') =>
      swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] Complete',
        request_id: key,
      })
    return { swarm, board: swarm.board, task, finish, workspaceRoot, dir }
  }
  return { workspaceRoot, dir, mount }
}

async function seedAccepted(
  m: ReturnType<ReturnType<typeof setupBoard>['mount']>,
  body = '<h1>v1</h1>',
) {
  const { swarm, board, task, workspaceRoot } = m
  await task('create_thread', { id: 'th', title: 'Thread' })
  await task('create', {
    id: 't1',
    thread_id: 'th',
    title: 'Deliverable',
    review_policy: 'independent',
  })
  await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    name: 'builder',
    role: 'worker',
    workspace: 'inherit',
    brief: 'Build report',
  })
  await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    name: 'inspector',
    role: 'verifier',
    workspace: 'inherit',
    brief: 'Check report',
  })
  swarm.onTurnStart('coordinator')
  board.updateMemberMetadata('inspector', { confinement: 'verified' })
  await task('assign_reviewer', { task_id: 't1', reviewer_id: 'inspector' })
  await task('assign', { task_id: 't1', owner: 'builder' })
  writeFileSync(join(workspaceRoot, 'report.html'), body, 'utf8')
  const staged = await swarm.executeTool('builder', 'stage_artifact', {
    path: 'report.html',
    title: 'Report',
  })
  const t = board.tasks.getTask('t1')!
  const sub = await task(
    'submit',
    {
      task_id: 't1',
      expected_revision: t.revision,
      evidence: [{ artifact_id: staged.artifactId, revision: staged.revision }],
    },
    'builder',
  )
  const afterSub = board.tasks.getTask('t1')!
  await task(
    'verdict',
    {
      task_id: 't1',
      submission_id: sub.submission!.id,
      expected_revision: afterSub.revision,
      assignment_version: afterSub.assignment_version,
      decision: 'accepted',
      reason: 'Verified',
    },
    'inspector',
  )
  return staged
}

describe('Ticket 03 persisted Stage file-identity idempotency', () => {
  it('preserves approval across same-author and coordinator repeats with and without restart', async () => {
    const { mount } = setupBoard()
    const first = mount()
    const staged = await seedAccepted(first, '<h1>v1</h1>')
    const genBefore = first.board.stageArtifact(staged.artifactId)?.generationId
    const verBefore = first.board.stageSnapshot().stageVersion
    const invBefore = first.board.events
      .all()
      .filter((e) => e.type === 'task_acceptance_invalidated').length

    const selfRepeat = await first.swarm.executeTool('builder', 'stage_artifact', {
      path: 'report.html',
    })
    expect(selfRepeat).toMatchObject({
      ok: true,
      unchanged: true,
      artifactId: staged.artifactId,
      revision: staged.revision,
    })
    expect(first.board.stageSnapshot().stageVersion).toBe(verBefore)
    expect(first.board.stageArtifact(staged.artifactId)?.generationId).toBe(genBefore)

    const coordRepeat = await first.swarm.executeTool('coordinator', 'stage_artifact', {
      path: 'report.html',
    })
    expect(coordRepeat).toMatchObject({
      ok: true,
      unchanged: true,
      artifactId: staged.artifactId,
      revision: staged.revision,
    })
    expect(first.board.stageArtifact(staged.artifactId)?.member).toBe('builder')
    first.swarm.close()

    const restarted = mount()
    const afterRestart = await restarted.swarm.executeTool('coordinator', 'stage_artifact', {
      path: 'report.html',
    })
    expect(afterRestart).toMatchObject({
      ok: true,
      unchanged: true,
      artifactId: staged.artifactId,
      revision: staged.revision,
    })
    expect(restarted.board.stageArtifact(staged.artifactId)?.generationId).toBe(genBefore)
    expect(restarted.board.tasks.getTask('t1')?.state).toBe('done')
    expect(
      restarted.board.events.all().filter((e) => e.type === 'task_acceptance_invalidated'),
    ).toHaveLength(invBefore)
    await expect(restarted.finish()).resolves.toMatchObject({ ok: true })
  })

  it('persists title updates once without invalidating approval and rotates on same-byte atomic replacement', async () => {
    const { mount, workspaceRoot } = setupBoard()
    const m = mount()
    const staged = await seedAccepted(m, '<h1>same</h1>')
    const genBefore = m.board.stageArtifact(staged.artifactId)?.generationId
    const verBefore = m.board.stageSnapshot().stageVersion ?? 0

    const titleUpdate = await m.swarm.executeTool('coordinator', 'stage_artifact', {
      path: 'report.html',
      title: 'Renamed Report',
    })
    expect(titleUpdate).toMatchObject({
      ok: true,
      unchanged: true,
      artifactId: staged.artifactId,
      revision: staged.revision,
    })
    expect(m.board.stageSnapshot().stageVersion).toBe(verBefore + 1)
    expect(m.board.stageArtifact(staged.artifactId)?.generationId).toBe(genBefore)
    expect(m.board.stageArtifact(staged.artifactId)?.member).toBe('builder')
    expect(m.board.tasks.getTask('t1')?.state).toBe('done')

    const tmpFile = join(workspaceRoot, 'report.tmp')
    writeFileSync(tmpFile, '<h1>same</h1>', 'utf8')
    renameSync(tmpFile, join(workspaceRoot, 'report.html'))

    const replaced = await m.swarm.executeTool('builder', 'stage_artifact', {
      path: 'report.html',
    })
    expect(replaced.unchanged).toBeUndefined()
    expect(replaced.revision).toBe(staged.revision + 1)
    expect(replaced.invalidatedTaskIds).toEqual(['t1'])
    expect(m.board.stageArtifact(staged.artifactId)?.generationId).not.toBe(genBefore)
    expect(m.board.tasks.getTask('t1')?.state).toBe('in_progress')
    await expect(m.finish()).rejects.toThrow(/t1/i)

    const t = m.board.tasks.getTask('t1')!
    const resub = await m.task(
      'submit',
      {
        task_id: 't1',
        expected_revision: t.revision,
        evidence: [{ artifact_id: replaced.artifactId, revision: replaced.revision }],
      },
      'builder',
    )
    const afterSub = m.board.tasks.getTask('t1')!
    await m.task(
      'verdict',
      {
        task_id: 't1',
        submission_id: resub.submission!.id,
        expected_revision: afterSub.revision,
        assignment_version: afterSub.assignment_version,
        decision: 'accepted',
        reason: 'Re-verified replacement',
      },
      'inspector',
    )
    await expect(m.finish('close-after-replace')).resolves.toMatchObject({ ok: true })
  })

  it('catches offline same-byte replacement on remount without double invalidation and refuses untrusted legacy manifests', async () => {
    const { mount, workspaceRoot, dir } = setupBoard()
    const m = mount()
    const staged = await seedAccepted(m, '<h1>offline</h1>')
    m.swarm.close()

    const tmpFile = join(workspaceRoot, 'report.offline.tmp')
    writeFileSync(tmpFile, '<h1>offline</h1>', 'utf8')
    renameSync(tmpFile, join(workspaceRoot, 'report.html'))

    const remounted = mount()
    expect(remounted.board.tasks.getTask('t1')?.state).toBe('in_progress')
    const invEventsAfterMount = remounted.board.events
      .all()
      .filter((e) => e.type === 'task_acceptance_invalidated').length
    expect(invEventsAfterMount).toBe(1)

    const republish = await remounted.swarm.executeTool('builder', 'stage_artifact', {
      path: 'report.html',
    })
    expect(republish.unchanged).toBeUndefined()
    expect(republish.invalidatedTaskIds).toBeUndefined()
    expect(
      remounted.board.events.all().filter((e) => e.type === 'task_acceptance_invalidated'),
    ).toHaveLength(1)
    remounted.swarm.close()

    const rawManifest = JSON.parse(readFileSync(join(dir, 'stage.json'), 'utf8')) as Record<
      string,
      unknown
    >
    delete rawManifest['fingerprints']
    writeFileSync(join(dir, 'stage.json'), JSON.stringify(rawManifest), 'utf8')

    const ro = new Board({ dir, swarmId: 'stage-idemp', workspaceRoot, readOnly: true })
    expect(ro.stageSnapshot().artifacts).toHaveLength(1)
    ro.close()
    expect(readFileSync(join(dir, 'stage.json'), 'utf8')).not.toContain('fingerprints')

    const legacyMount = mount()
    const legacyRepublish = await legacyMount.swarm.executeTool('builder', 'stage_artifact', {
      path: 'report.html',
    })
    expect(legacyRepublish.unchanged).toBeUndefined()
    expect(legacyRepublish.revision).toBe(republish.revision + 1)

    unlinkSync(join(workspaceRoot, 'report.html'))
    legacyMount.board.handleStageTargetMissing(`inherit:report.html`)
    writeFileSync(join(workspaceRoot, 'report.html'), '<h1>offline</h1>', 'utf8')
    const recreated = await legacyMount.swarm.executeTool('builder', 'stage_artifact', {
      path: 'report.html',
    })
    expect(recreated.unchanged).toBeUndefined()
    expect(recreated.artifactId).not.toBe(staged.artifactId)
  })
})
