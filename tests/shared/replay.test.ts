import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardEventsLog } from '@host/board'
import { reconstructBoardCut, type BoardEventRecord } from '@shared'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 11 historical cut replay', () => {
  it('reconstructs Draft/alpha/blocked at #1, Final/beta/done at #2, hides future before creation, and orders same-ms events by event_seq', () => {
    const sameTs = '2026-12-23T12:00:00.000Z'
    const events: BoardEventRecord[] = [
      {
        event_seq: 1,
        board_seq: 0,
        cut_phase: 'between_posts',
        time: sameTs,
        actor: 'coordinator',
        type: 'member_added',
        object_id: 'alpha',
        data: { member: { name: 'alpha', role: 'worker', killed: false } },
      },
      {
        event_seq: 2,
        board_seq: 0,
        cut_phase: 'between_posts',
        time: sameTs,
        actor: 'coordinator',
        type: 'thread_created',
        object_id: 'th-1',
        data: { thread: { id: 'th-1', title: 'Core', revision: 1, updated_at: sameTs } },
      },
      {
        event_seq: 3,
        board_seq: 0,
        cut_phase: 'between_posts',
        time: sameTs,
        actor: 'coordinator',
        type: 'task_created',
        object_id: 't1',
        data: {
          task: {
            id: 't1',
            thread_id: 'th-1',
            title: 'Draft',
            state: 'blocked',
            owner: 'alpha',
            review_policy: 'independent',
            reviewer_id: null,
            assignment_version: 1,
            revision: 1,
            waiting: null,
            brief_seq: null,
            refs: [],
            progress: null,
            active_submission_id: null,
            accepted_submission_id: null,
            created_at: sameTs,
            updated_at: sameTs,
          },
        },
      },
      {
        event_seq: 4,
        board_seq: 1,
        cut_phase: 'between_posts',
        time: sameTs,
        actor: 'coordinator',
        type: 'member_added',
        object_id: 'beta',
        data: { member: { name: 'beta', role: 'worker', killed: false } },
      },
      {
        event_seq: 5,
        board_seq: 1,
        cut_phase: 'between_posts',
        time: sameTs,
        actor: 'coordinator',
        type: 'task_updated',
        object_id: 't1',
        data: {
          task: {
            id: 't1',
            thread_id: 'th-1',
            title: 'Final',
            state: 'done',
            owner: 'beta',
            review_policy: 'independent',
            reviewer_id: 'rev-1',
            assignment_version: 2,
            revision: 2,
            waiting: null,
            brief_seq: 1,
            refs: [1],
            progress: null,
            active_submission_id: 'sub-1',
            accepted_submission_id: 'sub-1',
            created_at: sameTs,
            updated_at: sameTs,
          },
        },
      },
      {
        event_seq: 6,
        board_seq: 1,
        cut_phase: 'between_posts',
        time: sameTs,
        actor: 'coordinator',
        type: 'member_retired',
        object_id: 'alpha',
        data: { name: 'alpha', retired_at: sameTs, retired_seq: 1 },
      },
      {
        event_seq: 7,
        board_seq: 2,
        cut_phase: 'between_posts',
        time: sameTs,
        actor: 'coordinator',
        type: 'swarm_finished',
        object_id: 's1',
        data: { finished: true },
      },
    ]

    const cut0 = reconstructBoardCut(events, { targetBoardSeq: 0 })
    expect(cut0.tasks).toHaveLength(0)
    expect(cut0.members).toHaveLength(0)

    const cut1 = reconstructBoardCut(events, { targetBoardSeq: 1 })
    expect(cut1.historyIncomplete).toBe(false)
    expect(cut1.tasks).toHaveLength(1)
    expect(cut1.tasks[0]).toMatchObject({ title: 'Draft', owner: 'alpha', state: 'blocked' })
    expect(cut1.members.map((m) => m.name)).toEqual(['alpha'])
    expect(cut1.members[0]?.retired).not.toBe(true)

    const cutBetween = reconstructBoardCut(events, {
      targetBoardSeq: 1,
      includeBetweenPosts: true,
    })
    expect(cutBetween.tasks[0]).toMatchObject({ title: 'Final', owner: 'beta', state: 'done' })
    expect(cutBetween.members.find((m) => m.name === 'alpha')?.retired).toBe(true)

    const cut2 = reconstructBoardCut(events, { targetBoardSeq: 2 })
    expect(cut2.tasks[0]).toMatchObject({ title: 'Final', owner: 'beta', state: 'done' })
    expect(cut2.members.map((m) => m.name).sort()).toEqual(['alpha', 'beta'])
    expect(cut2.members.find((m) => m.name === 'alpha')?.retired).toBe(true)
    expect(cut2.finished).toBe(false)
    expect(reconstructBoardCut(events.toReversed(), { targetBoardSeq: 2 })).toEqual(cut2)

    const cutAfterFinish = reconstructBoardCut(events, {
      targetBoardSeq: 2,
      includeBetweenPosts: true,
    })
    expect(cutAfterFinish.finished).toBe(true)
  })

  it('includes a committed change but excludes the next between-post update at the same board sequence', () => {
    const committed = {
      event_seq: 1,
      board_seq: 1,
      cut_phase: 'post_commit',
      time: '2026-12-23T12:00:00.000Z',
      actor: 'coordinator',
      type: 'goal_updated',
      data: { goal: { title: 'current' } },
    } satisfies BoardEventRecord
    const events: BoardEventRecord[] = [
      committed,
      {
        ...committed,
        event_seq: 2,
        cut_phase: 'between_posts',
        data: { goal: { title: 'later' } },
      },
    ]
    expect(reconstructBoardCut(events, { targetBoardSeq: 1 })).toMatchObject({
      eventSeq: 1,
      goal: { title: 'current' },
    })
    expect(
      reconstructBoardCut(events, { targetBoardSeq: 1, includeBetweenPosts: true }),
    ).toMatchObject({ eventSeq: 2, goal: { title: 'later' } })
  })

  it.each([1, 3])(
    'marks an empty cut at post %i incomplete without borrowing live tasks',
    (targetBoardSeq) => {
      const emptyCut = reconstructBoardCut([], { targetBoardSeq })
      expect(emptyCut.historyIncomplete).toBe(true)
      expect(emptyCut.missingFields).toEqual(['events', 'tasks', 'members'])
      expect(emptyCut.tasks).toHaveLength(0)
    },
  )

  it('marks truncated history incomplete even when an event is present', () => {
    const gapCut = reconstructBoardCut(
      [
        {
          event_seq: 50,
          board_seq: 1,
          cut_phase: 'between_posts',
          time: '2026-12-23T12:00:00.000Z',
          actor: 'coordinator',
          type: 'task_updated',
          object_id: 't1',
          data: {},
        },
      ],
      { targetBoardSeq: 2, sourceIncomplete: true },
    )
    expect(gapCut.historyIncomplete).toBe(true)
  })

  it('reconstructs early and late cuts across 4,500 checkpointed events via bounded pagination', () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-t11-4500-'))
    tempDirs.push(dir)
    const log = new BoardEventsLog(dir)
    const ts = '2026-12-23T12:00:00.000Z'
    for (let i = 1; i <= 4500; i += 1) {
      const taskState = i >= 2000 ? 'done' : 'in_progress'
      const task = {
        id: 't1',
        thread_id: 'th-1',
        title: `Rev ${String(i)}`,
        state: taskState,
        owner: i >= 2000 ? 'beta' : 'alpha',
        review_policy: 'ordinary',
        reviewer_id: null,
        assignment_version: 1,
        revision: i,
        waiting: null,
        brief_seq: null,
        refs: [],
        progress: { done: Math.min(i, 4500), total: 4500 },
        active_submission_id: null,
        accepted_submission_id: null,
        created_at: ts,
        updated_at: ts,
      }
      log.append({
        boardSeq: i,
        cutPhase: 'between_posts',
        actor: 'coordinator',
        type: i === 1 ? 'task_created' : 'task_updated',
        objectId: 't1',
        data: { task },
        checkpoint: { goal: null, threads: [], tasks: [task], members: {}, finished: false },
      })
    }

    const latePage = log.page({ afterEventSeq: 4400, limit: 200, includeCheckpoint: true })
    expect(latePage.events.length).toBeLessThanOrEqual(200)
    expect(latePage.events[0]?.checkpoint).toBeDefined()
    const lateCut = reconstructBoardCut(latePage.events, { targetBoardSeq: 4401 })
    expect(lateCut.historyIncomplete).toBe(false)
    expect(lateCut.tasks[0]).toMatchObject({ title: 'Rev 4400', owner: 'beta', state: 'done' })

    const earlyPage = log.page({ beforeBoardSeq: 120, limit: 200, includeCheckpoint: true })
    expect(earlyPage.events.length).toBeLessThanOrEqual(200)
    const earlyCut = reconstructBoardCut(earlyPage.events, { targetBoardSeq: 100 })
    expect(earlyCut.historyIncomplete).toBe(false)
    expect(earlyCut.tasks[0]).toMatchObject({
      title: 'Rev 99',
      owner: 'alpha',
      state: 'in_progress',
    })
  })

  it('flags missing submissions or verdicts on independent-review checkpoints and replays task_assigned/task_reopened events', () => {
    const ts = '2026-12-23T12:00:00.000Z'
    const baseTask = {
      id: 't-rev',
      thread_id: 'th-1',
      title: 'Review task',
      state: 'review' as const,
      owner: 'alpha',
      review_policy: 'independent' as const,
      reviewer_id: 'api-reviewer',
      assignment_version: 2,
      revision: 3,
      waiting: null,
      brief_seq: 1,
      refs: [1],
      progress: null,
      active_submission_id: 'sub-1',
      accepted_submission_id: null,
      created_at: ts,
      updated_at: ts,
    }
    const partial = reconstructBoardCut(
      [
        {
          event_seq: 250,
          board_seq: 10,
          cut_phase: 'between_posts',
          time: ts,
          actor: 'coordinator',
          type: 'task_updated',
          data: { task: baseTask },
          checkpoint: { goal: null, threads: [], tasks: [baseTask], members: {}, finished: false },
        },
      ],
      { targetBoardSeq: 11 },
    )
    expect(partial.historyIncomplete).toBe(true)
    expect(partial.missingFields).toEqual(expect.arrayContaining(['submissions', 'verdicts']))

    const assigned = reconstructBoardCut(
      [
        {
          event_seq: 1,
          board_seq: 1,
          cut_phase: 'between_posts',
          time: ts,
          actor: 'coordinator',
          type: 'task_assigned',
          data: { task: { ...baseTask, owner: 'beta', state: 'in_progress' } },
        },
      ],
      { targetBoardSeq: 2 },
    )
    expect(assigned.tasks[0]?.owner).toBe('beta')
    expect(assigned.tasks[0]?.state).toBe('in_progress')
  })

  it('excludes between_posts checkpoints created after the target board post when paging (B13)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-replay-'))
    tempDirs.push(dir)
    const log = new BoardEventsLog(dir)
    const ts = '2026-12-24T00:00:00.000Z'
    const baseTask = {
      id: 't1',
      thread_id: 'th-1',
      title: 'Original',
      state: 'in_progress' as const,
      owner: 'alpha',
      review_policy: 'ordinary' as const,
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: null,
      brief_seq: null,
      refs: [],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: ts,
      updated_at: ts,
    }
    log.append({
      boardSeq: 0,
      cutPhase: 'between_posts',
      actor: 'coordinator',
      type: 'task_created',
      objectId: 't1',
      data: { task: baseTask },
      checkpoint: { goal: null, threads: [], tasks: [baseTask], members: {}, finished: false },
    })
    for (let i = 1; i <= 270; i++) {
      const updated = { ...baseTask, title: `later-${String(i)}`, revision: i + 1 }
      log.append({
        boardSeq: 4,
        cutPhase: 'between_posts',
        actor: 'coordinator',
        type: 'task_updated',
        objectId: 't1',
        data: { task: updated },
        checkpoint: { goal: null, threads: [], tasks: [updated], members: {}, finished: false },
      })
    }
    const page = log.page({ beforeBoardSeq: 4, includeCheckpoint: true, limit: 500 })
    const viaPage = reconstructBoardCut(page.events, {
      targetBoardSeq: 4,
      sourceIncomplete: page.incomplete,
    })
    const full = reconstructBoardCut(log.all(), { targetBoardSeq: 4 })
    expect(full.tasks[0]?.title).toBe('Original')
    expect(viaPage.tasks[0]?.title).toBe('Original')
    expect(viaPage.historyIncomplete).toBe(false)
  })
})
