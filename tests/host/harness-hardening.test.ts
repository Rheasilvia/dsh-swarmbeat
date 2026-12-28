import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SUPPORTED_STAGE_EXTENSIONS, type SwarmProjectionSnapshot } from '@shared'
import {
  SwarmOrchestrator,
  type CreatedMemberBinding,
  type CreateMemberSpec,
  type SwarmAgentAdapter,
} from '@host/swarm'

function createStubAdapter(snapshots: SwarmProjectionSnapshot[]): SwarmAgentAdapter {
  let seq = 0
  return {
    createCoordinator() {
      return { conversationId: 'conv-coord' }
    },
    async createMember(spec: CreateMemberSpec): Promise<CreatedMemberBinding> {
      seq += 1
      return {
        conversationId: `conv-${spec.name}-${String(seq)}`,
        dshSessionId: `sess-${spec.name}-${String(seq)}`,
      }
    },
    async deliverTurn() {},
    async stopMember() {},
    prepareModelSwitch: () => ({ select: () => undefined, notify: () => undefined }),
    currentModel: () => ({ provider: 'mock', model: 'mock-fast' }),
    async listModels() {
      return {
        models: [
          {
            provider: 'mock',
            id: 'mock-fast',
            display_name: 'Mock Fast',
            quota_remaining: 1,
            quota_resets: null,
          },
        ],
      }
    },
    startMonitorTimer() {},
    stopMonitorTimer() {},
    onStateChanged(snapshot) {
      snapshots.push(snapshot)
    },
  }
}

describe('agent harness and protocol hardening', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function setupSwarm(options: { readonly snapshots?: SwarmProjectionSnapshot[] } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-harness-hardening-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    const outside = join(root, 'outside')
    mkdirSync(ws, { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    mkdirSync(outside, { recursive: true })
    dirs.push(root)

    const snapshots = options.snapshots ?? []
    const orch = new SwarmOrchestrator({
      dir: dataDir,
      swarmId: 'harness-hardening',
      workspaceRoot: ws,
      defaultWorkspaceMode: 'inherit',
      adapter: createStubAdapter(snapshots),
    })
    return { root, ws, dataDir, outside, snapshots, orch }
  }

  it('validates stage_artifact existence, regular files, symlink containment, whitespace args, dynamic extensions, and hotReload/note observations', async () => {
    const { outside, orch } = setupSwarm()
    try {
      orch.ensureCoordinator({ isRunning: true })
      const addRes = await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'builder',
        brief: 'Build assets',
        paths: ['.'],
        workspace: 'share',
      })
      expect(addRes.ok).toBe(true)
      expect('note' in addRes && addRes.note).toContain('stage_artifact')

      const statusTurn1 = await orch.executeTool('coordinator', 'swarm', { action: 'status' })
      expect('note' in statusTurn1 && statusTurn1.note).toContain('stage_artifact')

      await expect(
        orch.executeTool('coordinator', 'stage_artifact', { url: 'http://localhost:5173' }),
      ).rejects.toThrow(/post_message, read_board, swarm_wait and stage_artifact are not available/)

      await orch.settleAfterTurn('coordinator')
      orch.onTurnEnd('coordinator')

      const builderWs = orch.board.member('builder')!.workspace!.path
      mkdirSync(join(builderWs, 'dist'), { recursive: true })
      mkdirSync(join(builderWs, 'notes'), { recursive: true })
      writeFileSync(join(builderWs, 'notes', 'readme.txt'), 'plain text', 'utf8')
      writeFileSync(join(builderWs, 'dist', 'app.html'), '<h1>hi</h1>', 'utf8')
      writeFileSync(join(outside, 'secret.html'), '<h1>secret</h1>', 'utf8')
      symlinkSync(join(outside, 'missing-dir'), join(builderWs, 'dist', 'dangling-out'))
      symlinkSync(
        join(builderWs, 'dist', 'missing.html'),
        join(builderWs, 'dist', 'dangling-in.html'),
      )

      await expect(
        orch.executeTool('builder', 'stage_artifact', { path: 'dist/missing.html' }),
      ).rejects.toThrow(
        new RegExp(
          `does not exist.*${builderWs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|create`,
          'i',
        ),
      )

      await expect(orch.executeTool('builder', 'stage_artifact', { path: 'dist' })).rejects.toThrow(
        'stage_artifact path must be a regular file, not a directory',
      )

      await expect(
        orch.executeTool('builder', 'stage_artifact', { path: 'dist/dangling-out/evil.html' }),
      ).rejects.toThrow('stage_artifact path escapes member workspace')

      await expect(
        orch.executeTool('builder', 'stage_artifact', {
          path: join(builderWs, 'dist/dangling-out/evil.html'),
        }),
      ).rejects.toThrow('stage_artifact path escapes member workspace')

      await expect(
        orch.executeTool('builder', 'stage_artifact', { path: 'dist/dangling-in.html' }),
      ).rejects.toThrow(/does not exist/i)

      let extError = ''
      try {
        await orch.executeTool('builder', 'stage_artifact', { path: 'notes/readme.txt' })
      } catch (error) {
        extError = error instanceof Error ? error.message : String(error)
      }
      for (const ext of SUPPORTED_STAGE_EXTENSIONS) {
        expect(extError, `missing extension ${ext}`).toContain(ext)
      }

      const stagedFile = await orch.executeTool('builder', 'stage_artifact', {
        path: 'dist/app.html',
        title: 'App',
      })
      expect(stagedFile).toMatchObject({
        ok: true,
        artifactId: stagedFile.artifactId,
        revision: 1,
        hotReload: true,
      })
      expect(stagedFile.note).toMatch(/hot-reload/i)

      const stagedUrl = await orch.executeTool('builder', 'stage_artifact', {
        path: '   ',
        url: 'http://localhost:5173',
        title: 'Local Dev',
      })
      expect(stagedUrl).toMatchObject({
        ok: true,
        artifactId: stagedUrl.artifactId,
        revision: 1,
        hotReload: false,
      })
      expect(stagedUrl.note).toMatch(/Swarm Stage|loopback/i)
    } finally {
      orch.close()
    }
  })

  it('authorizes before schema validation and reports effective role on stage_artifact denials', async () => {
    const { orch } = setupSwarm()
    try {
      orch.ensureCoordinator({ isRunning: true })
      await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'monitor',
        brief: 'Watch stalls',
      })
      await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'narrator-1',
        brief: 'Track overview',
      })
      await orch.settleAfterTurn('coordinator')
      orch.onTurnEnd('coordinator')

      await expect(orch.executeTool('narrator-1', 'post_message', {})).rejects.toThrow(
        /narrator members are read-only/i,
      )

      await expect(orch.executeTool('monitor', 'stage_artifact', {})).rejects.toThrow(
        'monitor members cannot call stage_artifact',
      )

      await expect(orch.executeTool('narrator-1', 'stage_artifact', {})).rejects.toThrow(
        'narrator members cannot call stage_artifact',
      )

      await expect(orch.executeTool('monitor', 'swarm', { action: 'title' })).rejects.toThrow(
        /only the coordinator can name the swarm/i,
      )
    } finally {
      orch.close()
    }
  })

  it('gates post_message suggest_prompt to unaddressed [done], emits round_start_seq, and clears prompt_suggestion before setFinished(false) on reopen', async () => {
    const snapshots: SwarmProjectionSnapshot[] = []
    const { orch } = setupSwarm({ snapshots })
    try {
      orch.ensureCoordinator({ isRunning: true })
      await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'Implement slice',
      })
      await orch.settleAfterTurn('coordinator')
      orch.onTurnEnd('coordinator')

      orch.onTurnStart('coordinator')
      await orch.executeTool('coordinator', 'swarm_wait', {
        since: orch.board.head,
        mentions_only: true,
        suggest_prompt: 'Wait for @alpha slice',
      })
      expect(orch.board.promptSuggestion?.text).toBe('Wait for @alpha slice')

      orch.onTurnStart('coordinator')
      const nonClosing = await orch.executeTool('coordinator', 'post_message', {
        to: ['@alpha'],
        text: '@alpha focus on tests',
        suggest_prompt: 'Should be ignored on active post',
      })
      expect(nonClosing.warnings.some((w) => /swarm_wait/i.test(w))).toBe(true)
      expect(orch.board.promptSuggestion?.text).toBe('Wait for @alpha slice')

      const addressedDone = await orch.executeTool('coordinator', 'post_message', {
        to: ['@alpha'],
        text: '[done] @alpha please double-check',
        suggest_prompt: 'Should be ignored on addressed done',
      })
      expect(orch.board.finished).toBe(false)
      expect(addressedDone.warnings.some((w) => /swarm_wait|remove @ mentions/i.test(w))).toBe(true)
      expect(orch.board.promptSuggestion?.text).toBe('Wait for @alpha slice')

      await orch.executeTool('alpha', 'read_board', { since: 0 })
      const realDone = await orch.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] Slice complete',
        suggest_prompt: 'Run post-done smoke check',
      })
      expect(realDone.ok).toBe(true)
      expect(orch.board.finished).toBe(true)
      expect(orch.board.promptSuggestion).toMatchObject({
        text: 'Run post-done smoke check',
        seq: realDone.seq,
      })

      const observedDuringReopen: Array<{
        readonly finished: boolean
        readonly promptSuggestion: SwarmProjectionSnapshot['prompt_suggestion']
      }> = []
      const unsub = orch.board.onChange(() => {
        const summary = orch.board.projectionSummary()
        observedDuringReopen.push({
          finished: summary.finished,
          promptSuggestion: summary.prompt_suggestion ?? null,
        })
      })

      await orch.reopen()
      unsub()

      expect(
        observedDuringReopen.some((entry) => !entry.finished && entry.promptSuggestion !== null),
      ).toBe(false)

      const afterFirstReopen = orch.board.projectionSummary()
      expect(afterFirstReopen.finished).toBe(false)
      expect(afterFirstReopen.prompt_suggestion).toBeUndefined()
      expect(afterFirstReopen.round_start_seq).toBeGreaterThan(realDone.seq)
      const firstReopenSeq = afterFirstReopen.round_start_seq!

      await orch.executeTool('coordinator', 'post_message', {
        to: ['@alpha'],
        text: '@alpha second round task',
      })
      await orch.executeTool('alpha', 'read_board', { since: 0 })
      await orch.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] Second round complete',
      })
      await orch.reopen()

      const afterSecondReopen = orch.board.projectionSummary()
      expect(afterSecondReopen.round_start_seq).toBeGreaterThan(firstReopenSeq)
    } finally {
      orch.close()
    }
  })

  it('tracks round_start_seq as undefined before any reopen', () => {
    const { orch } = setupSwarm()
    try {
      orch.ensureCoordinator({ isRunning: true })
      expect(orch.board.projectionSummary().round_start_seq).toBeUndefined()
    } finally {
      orch.close()
    }
  })

  it('fires onStateChanged without throwing when closing', () => {
    const { orch } = setupSwarm()
    const spy = vi.spyOn(orch.adapter, 'onStateChanged')
    orch.ensureCoordinator({ isRunning: true })
    expect(spy).toHaveBeenCalled()
    orch.close()
  })

  it('settles narrator across board.finished, defaults narrator waits to anything, and returns recovery hints on narrator/idle traps', async () => {
    const { orch } = setupSwarm()
    const deliverSpy = vi.spyOn(orch.adapter, 'deliverTurn')
    try {
      orch.ensureCoordinator({ isRunning: true })

      const addAlpha = await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'Worker task',
      })
      expect('note' in addAlpha && addAlpha.note).not.toContain('Read-only observer')

      const addNarrator = await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'narrator',
        brief: 'Maintain view.json',
      })
      expect(addNarrator.ok).toBe(true)
      expect('note' in addNarrator && addNarrator.note).toMatch(
        /Read-only observer \(narrator\):.*cannot call post_message.*never wait/i,
      )

      await orch.settleAfterTurn('coordinator')
      orch.onTurnEnd('coordinator')

      await expect(
        orch.executeTool('narrator', 'post_message', { to: [], text: 'hi' }),
      ).rejects.toThrow(/view\.json.*swarm_wait/i)

      orch.onTurnStart('narrator')
      const narratorReadInitial = await orch.executeTool('narrator', 'read_board', { since: 0 })
      expect(narratorReadInitial.ok).toBe(true)
      const explicitMentionsWait = await orch.executeTool('narrator', 'swarm_wait', {
        since: orch.board.head,
        mentions_only: true,
      })
      expect(explicitMentionsWait).toMatchObject({ ok: true, parked: true, mentionsOnly: true })
      expect(orch.board.member('narrator')?.wake_mode).toBe('mentions')

      orch.onTurnStart('narrator')
      const defaultNarratorWait = await orch.executeTool('narrator', 'swarm_wait', {
        since: orch.board.head,
      })
      expect(defaultNarratorWait).toMatchObject({ ok: true, parked: true, mentionsOnly: false })
      expect(orch.board.member('narrator')?.wake_mode).toBe('anything')

      orch.onTurnStart('coordinator')
      const mentionNarratorPost = await orch.executeTool('coordinator', 'post_message', {
        to: ['@narrator'],
        text: '@narrator please confirm status',
      })
      expect(
        mentionNarratorPost.warnings.some((w) => /read-only.*cannot call post_message/i.test(w)),
      ).toBe(true)

      const feedbackPost = await orch.executeTool('coordinator', 'post_message', {
        to: ['@narrator'],
        text: '@narrator user feedback: keep workstream copy concise',
      })
      expect(
        feedbackPost.warnings.some((w) => /read-only.*cannot call post_message/i.test(w)),
      ).toBe(false)

      const waitWhileAlphaWorking = await orch.executeTool('coordinator', 'swarm_wait', {
        since: orch.board.head,
        mentions_only: true,
      })
      expect(waitWhileAlphaWorking).toMatchObject({ ok: true, parked: true })
      expect(
        'note' in waitWhileAlphaWorking ? waitWhileAlphaWorking.note : undefined,
      ).toBeUndefined()

      orch.onTurnStart('alpha')
      await orch.executeTool('alpha', 'read_board', { since: 0 })
      await orch.executeTool('alpha', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator [done] finished',
      })
      await orch.executeTool('alpha', 'swarm_wait', { since: orch.board.head, mentions_only: true })
      orch.onTurnEnd('alpha')

      orch.onTurnStart('coordinator')
      await orch.executeTool('coordinator', 'read_board', { since: 0 })
      const waitWhileAllWorkersIdle = await orch.executeTool('coordinator', 'swarm_wait', {
        since: orch.board.head,
        mentions_only: true,
      })
      expect(waitWhileAllWorkersIdle).toMatchObject({ ok: true, parked: true })
      expect('note' in waitWhileAllWorkersIdle ? waitWhileAllWorkersIdle.note : '').toMatch(
        /0 running task workers.*@narrator.*\[done\]/i,
      )

      orch.onTurnStart('narrator')
      deliverSpy.mockClear()
      await orch.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] Swarm completed',
      })
      expect(orch.board.finished).toBe(true)

      const firstSettle = await orch.settleAfterTurn('narrator')
      expect(firstSettle.action).toBe('woke')
      expect(deliverSpy.mock.calls.some(([member]) => member.name === 'narrator')).toBe(true)

      orch.onTurnStart('narrator')
      await orch.executeTool('narrator', 'read_board', { since: 2 })
      const secondSettle = await orch.settleAfterTurn('narrator')
      expect(secondSettle.action).toBe('parked')
      orch.onTurnEnd('narrator')

      const narratorAfter = orch.board.member('narrator')!
      expect(narratorAfter.phase).toBe('waiting')
      expect(narratorAfter.wake_mode).toBe('anything')
      expect(narratorAfter.last_read_seq).toBe(orch.board.head)
    } finally {
      orch.close()
    }
  })
})
