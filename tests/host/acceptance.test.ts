import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

function makeHarness(prefix = 'swarmbeat-t09-') {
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
    swarmId: 'accept-test',
    workspaceRoot: root,
    maxLiveWorkers: 8,
    adapter,
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  return { root, dir, adapter, swarm }
}

async function callTask(
  swarm: SwarmOrchestrator,
  actor: string,
  op: string,
  payload: Record<string, unknown> = {},
) {
  return swarm.executeTool(actor, 'swarm', {
    action: 'task',
    task_op: op,
    payload: JSON.stringify(payload),
  } as Record<string, unknown>)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 09 independent Verifier acceptance and Stage generationId', () => {
  it('enforces submit -> verdict with generationId, confinement check, r1/r2/r3 history, and rejects unauthorized callers', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-owner',
        role: 'worker',
        brief: 'Build parser',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-reviewer',
        role: 'verifier',
        brief: 'Review parser',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'other-reviewer',
        role: 'verifier',
        brief: 'Other verifier',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.updateMemberMetadata('api-reviewer', { confinement: 'verified' })
      swarm.board.updateMemberMetadata('other-reviewer', { confinement: 'verified' })

      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th-1', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th-1',
        title: 'Parser',
        acceptance: 'Passes contract',
        review_policy: 'independent',
      })
      await callTask(swarm, 'coordinator', 'assign', { task_id: 't1', owner: 'api-owner' })
      await callTask(swarm, 'coordinator', 'assign_reviewer', {
        task_id: 't1',
        reviewer_id: 'api-reviewer',
      })

      const art1 = swarm.board.upsertStageArtifact({
        member: 'api-owner',
        workspaceMode: 'inherit',
        dedupeKey: 'art:parser',
        target: 'parser.md',
        kind: 'markdown',
      }).artifact
      expect(art1.generationId).toBeTruthy()

      const sub1 = (await callTask(swarm, 'api-owner', 'submit', {
        task_id: 't1',
        summary: 'r1 draft',
        evidence: [
          {
            artifact_id: art1.id,
            revision: art1.revision,
            generation_id: art1.generationId,
          },
        ],
      })) as {
        ok: true
        submission: { id: string }
        task: { revision: number; assignment_version: number }
      }
      expect(sub1.ok).toBe(true)

      await expect(
        callTask(swarm, 'api-owner', 'verdict', {
          task_id: 't1',
          submission_id: sub1.submission.id,
          expected_revision: sub1.task.revision,
          assignment_version: sub1.task.assignment_version,
          decision: 'accepted',
          reason: 'self approve',
          evidence: [],
        }),
      ).rejects.toThrow()

      await expect(
        callTask(swarm, 'coordinator', 'verdict', {
          task_id: 't1',
          submission_id: sub1.submission.id,
          expected_revision: sub1.task.revision,
          assignment_version: sub1.task.assignment_version,
          decision: 'accepted',
          reason: 'coord override',
          evidence: [],
        }),
      ).rejects.toThrow()

      await expect(
        callTask(swarm, 'other-reviewer', 'verdict', {
          task_id: 't1',
          submission_id: sub1.submission.id,
          expected_revision: sub1.task.revision,
          assignment_version: sub1.task.assignment_version,
          decision: 'accepted',
          reason: 'wrong verifier',
          evidence: [],
        }),
      ).rejects.toThrow()

      const returned = (await callTask(swarm, 'api-reviewer', 'verdict', {
        task_id: 't1',
        submission_id: sub1.submission.id,
        expected_revision: sub1.task.revision,
        assignment_version: sub1.task.assignment_version,
        decision: 'returned',
        reason: 'Missing trailing comma test',
        request_id: 'vrd-r1',
        evidence: [
          { artifact_id: art1.id, revision: art1.revision, generation_id: art1.generationId },
        ],
      })) as { ok: true; task: { state: string; revision: number } }
      expect(returned.task.state).toBe('in_progress')

      const art2 = swarm.board.upsertStageArtifact({
        member: 'api-owner',
        workspaceMode: 'inherit',
        dedupeKey: 'art:parser',
        target: 'parser.md',
        kind: 'markdown',
      }).artifact
      expect(art2.generationId).not.toBe(art1.generationId)

      swarm.board.upsertStageArtifact({
        member: 'api-owner',
        workspaceMode: 'inherit',
        dedupeKey: 'art:unrelated',
        target: 'other.md',
        kind: 'markdown',
      })

      const sub2 = (await callTask(swarm, 'api-owner', 'submit', {
        task_id: 't1',
        summary: 'r2 fixed',
        evidence: [
          { artifact_id: art2.id, revision: art2.revision, generation_id: art2.generationId },
        ],
      })) as {
        ok: true
        submission: { id: string }
        task: { revision: number; assignment_version: number }
      }

      const accepted1 = (await callTask(swarm, 'api-reviewer', 'verdict', {
        task_id: 't1',
        submission_id: sub2.submission.id,
        expected_revision: sub2.task.revision,
        assignment_version: sub2.task.assignment_version,
        decision: 'accepted',
        reason: 'All edge cases verified',
        request_id: 'vrd-r2',
        evidence: [
          { artifact_id: art2.id, revision: art2.revision, generation_id: art2.generationId },
        ],
      })) as { ok: true; task: { state: string; accepted_submission_id: string } }
      expect(accepted1.task.state).toBe('done')
      expect(accepted1.task.accepted_submission_id).toBe(sub2.submission.id)

      const dup = (await callTask(swarm, 'api-reviewer', 'verdict', {
        task_id: 't1',
        submission_id: sub2.submission.id,
        expected_revision: sub2.task.revision,
        assignment_version: sub2.task.assignment_version,
        decision: 'accepted',
        reason: 'All edge cases verified',
        request_id: 'vrd-r2',
        evidence: [
          { artifact_id: art2.id, revision: art2.revision, generation_id: art2.generationId },
        ],
      })) as { ok: true; duplicate?: boolean }
      expect(dup.duplicate).toBe(true)

      const art3 = swarm.board.upsertStageArtifact({
        member: 'api-owner',
        workspaceMode: 'inherit',
        dedupeKey: 'art:parser',
        target: 'parser.md',
        kind: 'markdown',
      }).artifact
      expect(art3.generationId).not.toBe(art2.generationId)

      const snap = swarm.board.tasksSnapshot()
      expect(snap.verdicts).toHaveLength(2)
      expect(snap.verdicts[1]?.submission_id).toBe(sub2.submission.id)

      await expect(
        callTask(swarm, 'api-reviewer', 'verdict', {
          task_id: 't1',
          submission_id: sub2.submission.id,
          expected_revision: sub2.task.revision,
          assignment_version: sub2.task.assignment_version,
          decision: 'returned',
          reason: 'Conflicting retry',
          request_id: 'vrd-r2',
          evidence: [],
        }),
      ).rejects.toThrow(/conflict/i)

      swarm.board.updateMemberMetadata('api-reviewer', { confinement: 'unverified' })
      await callTask(swarm, 'coordinator', 'reopen', { task_id: 't1' })
      const sub3 = (await callTask(swarm, 'api-owner', 'submit', {
        task_id: 't1',
        summary: 'r3 change',
        evidence: [
          { artifact_id: art3.id, revision: art3.revision, generation_id: art3.generationId },
        ],
      })) as {
        ok: true
        submission: { id: string }
        task: { revision: number; assignment_version: number }
      }
      await expect(
        callTask(swarm, 'api-reviewer', 'verdict', {
          task_id: 't1',
          submission_id: sub3.submission.id,
          expected_revision: sub3.task.revision,
          assignment_version: sub3.task.assignment_version,
          decision: 'accepted',
          reason: 'Unverified approve attempt',
          evidence: [
            { artifact_id: art3.id, revision: art3.revision, generation_id: art3.generationId },
          ],
        }),
      ).rejects.toThrow(/unverified|confinement/i)
    } finally {
      swarm.close()
    }
  })

  it('enforces A01/A02/A03/A09/A10/A18 verdict binding, immutability, top-level params, and artifact replacement invalidation', async () => {
    const { swarm, dir } = makeHarness('swarmbeat-accept-reg-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Build module',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev',
        role: 'verifier',
        brief: 'Verify module',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })

      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Main' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't',
        thread_id: 'th',
        title: 'Module',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
        acceptance: 'r1',
      })

      const stage = () =>
        swarm.board.upsertStageArtifact({
          member: 'author',
          workspaceMode: 'inherit',
          dedupeKey: 'art:mod',
          target: 'mod.md',
          kind: 'markdown',
        }).artifact

      await expect(
        callTask(swarm, 'coordinator', 'update', { task_id: 't', review_policy: 'ordinary' }),
      ).rejects.toThrow(/downgrade|independent/i)

      const a1 = stage()
      const s1 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't',
        evidence: [{ artifact_id: a1.id, generation_id: a1.generationId, revision: a1.revision }],
      })) as {
        ok: true
        submission: { id: string }
        task: { revision: number; assignment_version: number }
      }
      stage()
      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't',
          submission_id: s1.submission.id,
          expected_revision: s1.task.revision,
          assignment_version: s1.task.assignment_version,
          decision: 'accepted',
          reason: 'omit evidence check',
        }),
      ).rejects.toThrow(/stale|generation/i)

      const a2 = stage()
      const s2 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't',
        evidence: [{ artifact_id: a2.id, generation_id: a2.generationId, revision: a2.revision }],
      })) as {
        ok: true
        submission: { id: string }
        task: { revision: number; assignment_version: number }
      }
      await callTask(swarm, 'coordinator', 'update', {
        task_id: 't',
        acceptance: 'r2',
        expected_revision: s2.task.revision,
      })
      const afterCrit = swarm.board.tasks.getTask('t')!
      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't',
          submission_id: s2.submission.id,
          expected_revision: afterCrit.revision,
          assignment_version: afterCrit.assignment_version,
          decision: 'accepted',
          reason: 'criteria shifted',
        }),
      ).rejects.toThrow(/assignment_version|acceptance/i)

      const a3 = stage()
      const s3 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't',
        evidence: [{ artifact_id: a3.id, generation_id: a3.generationId, revision: a3.revision }],
      })) as {
        ok: true
        submission: { id: string }
        task: { revision: number; assignment_version: number }
      }

      const topLevelRes = await swarm.executeTool('rev', 'swarm', {
        action: 'task',
        task_op: 'verdict',
        task_id: 't',
        submission_id: s3.submission.id,
        decision: 'accepted',
        payload: JSON.stringify({
          expected_revision: s3.task.revision,
          assignment_version: s3.task.assignment_version,
          reason: 'top-level args accepted',
          request_id: 'v-final',
        }),
      })
      expect(topLevelRes.ok).toBe(true)

      await expect(
        swarm.executeTool('rev', 'swarm', {
          action: 'task',
          task_op: 'verdict',
          task_id: 't',
          submission_id: s3.submission.id,
          decision: 'returned',
          payload: JSON.stringify({
            expected_revision: s3.task.revision + 1,
            assignment_version: s3.task.assignment_version,
            reason: 'conflicting second decision',
            request_id: 'v-other',
          }),
        }),
      ).rejects.toThrow(/review|terminal/i)

      await expect(
        swarm.executeTool('rev', 'swarm', {
          action: 'task',
          task_op: 'verdict',
          task_id: 't',
          submission_id: s3.submission.id,
          decision: 'returned',
          payload: JSON.stringify({
            decision: 'accepted',
            expected_revision: s3.task.revision + 1,
            assignment_version: s3.task.assignment_version,
            reason: 'mismatch top-level vs payload',
          }),
        }),
      ).rejects.toThrow(/conflicting decision/i)

      expect(swarm.board.tasks.getTask('t')?.state).toBe('done')
      expect(swarm.board.tasks.getTask('t')?.accepted_submission_id).toBe(s3.submission.id)

      stage()
      const invalidated = swarm.board.tasks.getTask('t')!
      expect(invalidated.state).toBe('in_progress')
      expect(invalidated.accepted_submission_id).toBeNull()
      expect(swarm.board.tasksSnapshot().verdicts).toHaveLength(1)
      expect(dir.length).toBeGreaterThan(0)
    } finally {
      swarm.close()
    }
  })

  it('rejects phantom board posts, whitespace reasons, unconfined retries, unrefreshed disk replacements, and offline deletions (B07/B08/B10/B14/B15)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-r2-accept-'))
    tempDirs.push(root)
    const dir = join(root, 'board')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 'r2-accept',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    adapter.attachOrchestrator(swarm)
    swarm.ensureCoordinator({ model: 'mock-fast' })
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev',
        role: 'verifier',
        brief: 'Verifier',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Main' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't',
        thread_id: 'th',
        title: 'Evidence check',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
        acceptance: 'r1',
      })

      await expect(
        callTask(swarm, 'author', 'submit', {
          task_id: 't',
          seq: 12345,
          evidence: [{ seq: 12345 }],
        }),
      ).rejects.toThrow(/12345|does not exist/i)

      const filePath = join(root, 'parser.md')
      writeFileSync(filePath, 'v1 initial bytes', 'utf8')
      const art1 = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:parser',
        target: 'parser.md',
        kind: 'markdown',
      }).artifact
      const sub1 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't',
        evidence: [
          { artifact_id: art1.id, generation_id: art1.generationId, revision: art1.revision },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }

      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't',
          submission_id: sub1.submission.id,
          expected_revision: sub1.task.revision,
          assignment_version: sub1.task.assignment_version,
          decision: 'accepted',
          reason: '   ',
        }),
      ).rejects.toThrow(/empty|reason|too small|>=1|min/i)
      expect(swarm.board.tasks.getTask('t')?.state).toBe('review')

      unlinkSync(filePath)
      writeFileSync(filePath, 'v2 replaced bytes without refresh', 'utf8')
      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't',
          submission_id: sub1.submission.id,
          expected_revision: sub1.task.revision,
          assignment_version: sub1.task.assignment_version,
          decision: 'accepted',
          reason: 'stale disk bytes',
        }),
      ).rejects.toThrow(/content hash|changed|stale/i)

      const art2 = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:parser',
        target: 'parser.md',
        kind: 'markdown',
      }).artifact
      const sub2 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't',
        evidence: [
          { artifact_id: art2.id, generation_id: art2.generationId, revision: art2.revision },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      const approvePayload = {
        task_id: 't',
        submission_id: sub2.submission.id,
        expected_revision: sub2.task.revision,
        assignment_version: sub2.task.assignment_version,
        decision: 'accepted',
        reason: 'verified v2',
        request_id: 'vrd-ok',
      }
      await callTask(swarm, 'rev', 'verdict', approvePayload)
      const dupOk = (await callTask(swarm, 'rev', 'verdict', approvePayload)) as {
        ok: true
        duplicate?: boolean
      }
      expect(dupOk.duplicate).toBe(true)

      swarm.board.updateMemberMetadata('rev', { confinement: 'unverified' })
      await expect(callTask(swarm, 'rev', 'verdict', approvePayload)).rejects.toThrow(
        /unverified|confinement/i,
      )
      expect(swarm.board.tasksSnapshot().verdicts).toHaveLength(1)

      swarm.close()
      unlinkSync(filePath)
      const reopened = new Board({ dir, swarmId: 'r2-accept', workspaceRoot: root })
      try {
        const afterOffline = reopened.tasks.getTask('t')!
        expect(afterOffline.state).toBe('in_progress')
        expect(afterOffline.accepted_submission_id).toBeNull()
        expect(reopened.tasksSnapshot().verdicts).toHaveLength(1)
      } finally {
        reopened.close()
      }
    } finally {
      swarm.close()
    }
  })
})
