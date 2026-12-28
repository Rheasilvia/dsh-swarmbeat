import { mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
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

  it('requires verifiable evidence on submit and verdict and detects same-byte file replacement (C01, C02, C03)', async () => {
    const { root, swarm } = makeHarness('swarmbeat-r3-ev-')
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
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Evidence check',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })

      await expect(
        callTask(swarm, 'author', 'submit', { task_id: 't1', evidence: [{}] }),
      ).rejects.toThrow(/evidence/i)
      await expect(
        callTask(swarm, 'author', 'submit', {
          task_id: 't1',
          evidence: [{ label: 'label only' }],
        }),
      ).rejects.toThrow(/evidence/i)
      await expect(
        callTask(swarm, 'author', 'submit', {
          task_id: 't1',
          evidence: [{ artifact_id: '   ' }],
        }),
      ).rejects.toThrow(/evidence|artifact/i)

      const noEvSub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        summary: 'no evidence attached',
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }

      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't1',
          submission_id: noEvSub.submission.id,
          expected_revision: noEvSub.task.revision,
          assignment_version: noEvSub.task.assignment_version,
          decision: 'accepted',
          reason: 'no evidence',
        }),
      ).rejects.toThrow(/evidence/i)
      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't1',
          submission_id: noEvSub.submission.id,
          expected_revision: noEvSub.task.revision,
          assignment_version: noEvSub.task.assignment_version,
          decision: 'accepted',
          reason: 'empty evidence object',
          evidence: [{}],
        }),
      ).rejects.toThrow(/evidence/i)
      expect(swarm.board.tasks.getTask('t1')?.state).toBe('review')
      expect(swarm.board.tasksSnapshot().verdicts).toHaveLength(0)

      const filePath = join(root, 'same-bytes.md')
      const backupPath = join(root, 'same-bytes.bak')
      writeFileSync(filePath, 'identical payload', 'utf8')
      const art = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:c03',
        target: 'same-bytes.md',
        kind: 'markdown',
      }).artifact
      const sameByteSub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        evidence: [
          { artifact_id: art.id, generation_id: art.generationId, revision: art.revision },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }

      renameSync(filePath, backupPath)
      writeFileSync(filePath, 'identical payload', 'utf8')
      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't1',
          submission_id: sameByteSub.submission.id,
          expected_revision: sameByteSub.task.revision,
          assignment_version: sameByteSub.task.assignment_version,
          decision: 'accepted',
          reason: 'same bytes new inode',
        }),
      ).rejects.toThrow(/identity|replaced|changed|stale/i)
      expect(swarm.board.tasksSnapshot().verdicts).toHaveLength(0)

      const refreshed = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:c03',
        target: 'same-bytes.md',
        kind: 'markdown',
      }).artifact
      const goodSub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        evidence: [
          {
            artifact_id: refreshed.id,
            generation_id: refreshed.generationId,
            revision: refreshed.revision,
          },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: goodSub.submission.id,
        expected_revision: goodSub.task.revision,
        assignment_version: goodSub.task.assignment_version,
        decision: 'accepted',
        reason: 'verified untouched file',
      })
      expect(swarm.board.tasks.getTask('t1')?.state).toBe('done')
    } finally {
      swarm.close()
    }
  })

  it('pins verifier-introduced artifact evidence against online republication and offline edits while ignoring unrelated artifacts (C07, C12, C18)', async () => {
    const { root, dir, swarm } = makeHarness('swarmbeat-r3-pin-')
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
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Verifier artifact pin',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })
      const targetPath = join(root, 'target.md')
      const unrelatedPath = join(root, 'other.md')
      writeFileSync(targetPath, 'target v1', 'utf8')
      writeFileSync(unrelatedPath, 'other v1', 'utf8')
      const stagedTarget = (await swarm.executeTool('author', 'stage_artifact', {
        path: 'target.md',
        title: 'Target v1',
      })) as { artifactId: string; revision: number }
      await swarm.executeTool('author', 'stage_artifact', {
        path: 'other.md',
        title: 'Other v1',
      })
      const targetArt = { id: stagedTarget.artifactId, revision: stagedTarget.revision }

      const sub1 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        summary: 'ready for verifier artifact citation',
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub1.submission.id,
        expected_revision: sub1.task.revision,
        assignment_version: sub1.task.assignment_version,
        decision: 'accepted',
        reason: 'verified target artifact',
        evidence: [{ artifact_id: targetArt.id }],
      })
      const pinnedRef = swarm.board
        .tasksSnapshot()
        .verdicts.find((v) => v.submission_id === sub1.submission.id)?.evidence[0]
      expect(pinnedRef?.content_sha256).toBeTruthy()
      expect(pinnedRef?.file_identity).toBeTruthy()
      expect(pinnedRef?.revision).toBe(targetArt.revision)

      writeFileSync(unrelatedPath, 'other v2', 'utf8')
      await swarm.executeTool('author', 'stage_artifact', { path: 'other.md', title: 'Other v2' })
      expect(swarm.board.tasks.getTask('t1')?.state).toBe('done')

      writeFileSync(targetPath, 'target v2', 'utf8')
      await swarm.executeTool('author', 'stage_artifact', { path: 'target.md', title: 'Target v2' })
      expect(swarm.board.tasks.getTask('t1')?.state).toBe('in_progress')
      expect(swarm.board.tasks.getTask('t1')?.accepted_submission_id).toBeNull()

      const sub2 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        summary: 'resubmit for offline edit check',
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub2.submission.id,
        expected_revision: sub2.task.revision,
        assignment_version: sub2.task.assignment_version,
        decision: 'accepted',
        reason: 'verified target v2',
        evidence: [{ artifact_id: targetArt.id }],
      })
      swarm.close()

      writeFileSync(targetPath, 'offline tampered content', 'utf8')
      const reopened = new Board({ dir, swarmId: 'accept-test', workspaceRoot: root })
      try {
        expect(reopened.tasks.getTask('t1')?.state).toBe('in_progress')
        expect(reopened.tasks.getTask('t1')?.accepted_submission_id).toBeNull()
      } finally {
        reopened.close()
      }
    } finally {
      swarm.close()
    }
  })

  it('invalidates offline deleted artifacts on first read-only load without disk writes (C06) and revokes tasks whose sole evidence post disappears (C15)', async () => {
    const { root, dir, swarm } = makeHarness('swarmbeat-r3-offline-')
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
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't-art',
        thread_id: 'th',
        title: 'Artifact task',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't-post',
        thread_id: 'th',
        title: 'Post evidence task',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't-keep',
        thread_id: 'th',
        title: 'Unrelated task',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })

      const artPath = join(root, 'drop.md')
      writeFileSync(artPath, 'artifact bytes', 'utf8')
      const art = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:drop',
        target: 'drop.md',
        kind: 'markdown',
      }).artifact
      const artSub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't-art',
        evidence: [
          { artifact_id: art.id, generation_id: art.generationId, revision: art.revision },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't-art',
        submission_id: artSub.submission.id,
        expected_revision: artSub.task.revision,
        assignment_version: artSub.task.assignment_version,
        decision: 'accepted',
        reason: 'art verified',
      })

      const dropPost = await swarm.board.append({
        agent: 'author',
        to: [],
        text: 'sole post evidence',
      })
      const keepPost = await swarm.board.append({
        agent: 'author',
        to: [],
        text: 'unrelated post evidence',
      })
      const postSub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't-post',
        evidence: [{ seq: dropPost.seq }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't-post',
        submission_id: postSub.submission.id,
        expected_revision: postSub.task.revision,
        assignment_version: postSub.task.assignment_version,
        decision: 'accepted',
        reason: 'post verified',
      })
      const keepSub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't-keep',
        evidence: [{ seq: keepPost.seq }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't-keep',
        submission_id: keepSub.submission.id,
        expected_revision: keepSub.task.revision,
        assignment_version: keepSub.task.assignment_version,
        decision: 'accepted',
        reason: 'unrelated post verified',
      })

      swarm.close()
      unlinkSync(artPath)
      const tasksBytesBefore = readFileSync(join(dir, 'tasks.json'))
      const readOnlyBoard = new Board({
        dir,
        swarmId: 'accept-test',
        workspaceRoot: root,
        readOnly: true,
      })
      try {
        expect(readOnlyBoard.tasks.getTask('t-art')?.state).toBe('in_progress')
        expect(readOnlyBoard.tasks.getTask('t-art')?.accepted_submission_id).toBeNull()
        expect(readFileSync(join(dir, 'tasks.json')).equals(tasksBytesBefore)).toBe(true)
      } finally {
        readOnlyBoard.close()
      }

      const boardPath = join(dir, 'board.jsonl')
      const boardLines = readFileSync(boardPath, 'utf8').split('\n')
      writeFileSync(
        boardPath,
        boardLines
          .filter((line) => !line || (JSON.parse(line) as { seq?: number }).seq !== dropPost.seq)
          .join('\n'),
        'utf8',
      )
      const rwBoard = new Board({ dir, swarmId: 'accept-test', workspaceRoot: root })
      try {
        expect(rwBoard.tasks.getTask('t-post')?.state).toBe('in_progress')
        expect(rwBoard.tasks.getTask('t-post')?.accepted_submission_id).toBeNull()
        expect(rwBoard.tasks.getTask('t-keep')?.state).toBe('done')
        expect(rwBoard.tasks.getTask('t-keep')?.accepted_submission_id).toBe(keepSub.submission.id)
      } finally {
        rwBoard.close()
      }
    } finally {
      swarm.close()
    }
  })

  it('rejects localhost-only approval while allowing localhost preview paired with durable evidence (D02/D17)', async () => {
    const { swarm, dir, root } = makeHarness('swarmbeat-d02-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author worker',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev',
        role: 'verifier',
        brief: 'Verifier',
      })
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'UI' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't-local',
        thread_id: 'th',
        title: 'Preview only',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })

      const preview = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'url:http://localhost:4321/',
        target: 'http://localhost:4321/',
        kind: 'localhost',
        title: 'Live Preview',
      }).artifact

      const subOnlyPreview = (await callTask(swarm, 'author', 'submit', {
        task_id: 't-local',
        evidence: [
          {
            artifact_id: preview.id,
            revision: preview.revision,
            generation_id: preview.generationId,
          },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }

      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't-local',
          submission_id: subOnlyPreview.submission.id,
          expected_revision: subOnlyPreview.task.revision,
          assignment_version: subOnlyPreview.task.assignment_version,
          decision: 'accepted',
          reason: 'preview looked fine',
        }),
      ).rejects.toThrow(/durable|localhost/i)
      expect(swarm.board.tasks.getTask('t-local')?.state).toBe('review')
      expect(swarm.board.tasksSnapshot().verdicts).toHaveLength(0)

      const proofPost = await swarm.board.append({
        agent: 'author',
        to: [],
        text: 'durable verification transcript',
      })
      const subWithDurable = (await callTask(swarm, 'author', 'submit', {
        task_id: 't-local',
        evidence: [
          {
            artifact_id: preview.id,
            revision: preview.revision,
            generation_id: preview.generationId,
          },
          { seq: proofPost.seq },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't-local',
        submission_id: subWithDurable.submission.id,
        expected_revision: subWithDurable.task.revision,
        assignment_version: subWithDurable.task.assignment_version,
        decision: 'accepted',
        reason: 'preview + durable board post verified',
      })
      expect(swarm.board.tasks.getTask('t-local')?.state).toBe('done')
      expect(swarm.board.tasks.getTask('t-local')?.accepted_submission_id).toBe(
        subWithDurable.submission.id,
      )
      swarm.close()

      const remount = new Board({
        dir,
        swarmId: 'accept-test',
        workspaceRoot: root,
        readOnly: true,
      })
      try {
        expect(remount.tasks.getTask('t-local')?.state).toBe('done')
        expect(remount.tasks.getTask('t-local')?.accepted_submission_id).toBe(
          subWithDurable.submission.id,
        )
      } finally {
        remount.close()
      }
    } finally {
      swarm.close()
    }
  })

  it('treats same verdict request_id with mutated reason or evidence as a conflict (D10)', async () => {
    const { swarm } = makeHarness('swarmbeat-d10-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author worker',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev',
        role: 'verifier',
        brief: 'Verifier',
      })
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Task',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })

      const p1 = await swarm.board.append({ agent: 'author', to: [], text: 'evidence 1' })
      const p2 = await swarm.board.append({ agent: 'author', to: [], text: 'evidence 2' })
      const sub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        evidence: [{ seq: p1.seq }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }

      const first = (await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub.submission.id,
        expected_revision: sub.task.revision,
        assignment_version: sub.task.assignment_version,
        decision: 'accepted',
        reason: 'original reason',
        evidence: [{ seq: p1.seq }],
        request_id: 'vrd-d10',
      })) as { ok: true; duplicate?: boolean }
      expect(first.ok).toBe(true)

      const exactRetry = (await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub.submission.id,
        expected_revision: sub.task.revision,
        assignment_version: sub.task.assignment_version,
        decision: 'accepted',
        reason: 'original reason',
        evidence: [{ seq: p1.seq }],
        request_id: 'vrd-d10',
      })) as { ok: true; duplicate?: boolean }
      expect(exactRetry.duplicate).toBe(true)

      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't1',
          submission_id: sub.submission.id,
          expected_revision: sub.task.revision,
          assignment_version: sub.task.assignment_version,
          decision: 'accepted',
          reason: 'mutated reason only',
          evidence: [{ seq: p1.seq }],
          request_id: 'vrd-d10',
        }),
      ).rejects.toThrow(/conflict/i)

      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't1',
          submission_id: sub.submission.id,
          expected_revision: sub.task.revision,
          assignment_version: sub.task.assignment_version,
          decision: 'accepted',
          reason: 'original reason',
          evidence: [{ seq: p2.seq }],
          request_id: 'vrd-d10',
        }),
      ).rejects.toThrow(/conflict/i)

      await expect(
        callTask(swarm, 'rev', 'verdict', {
          task_id: 't1',
          submission_id: sub.submission.id,
          expected_revision: sub.task.revision,
          assignment_version: sub.task.assignment_version,
          decision: 'accepted',
          reason: 'original reason',
          evidence: [{ seq: 9999 }],
          request_id: 'vrd-d10',
        }),
      ).rejects.toThrow(/conflict/i)

      expect(swarm.board.tasksSnapshot().verdicts).toHaveLength(1)
    } finally {
      swarm.close()
    }
  })
})
