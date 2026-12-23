import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
})
