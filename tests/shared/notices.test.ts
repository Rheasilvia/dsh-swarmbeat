import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  buildForkNotice,
  buildForkPreamble,
  buildHeadHookNotice,
  buildModelSwitchNotice,
  buildQuotaWarningNotice,
  buildRestartRecoveryNotice,
  SWARM_SILENT_USER_WAIT_REMINDER,
  SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
  type RestartRecoveryNoticeOptions,
} from '@shared'
import { assembleSystemPrompt, buildMonitorTickPrompt, buildSystemPrompt } from '@host/agent'

describe('swarm notices', () => {
  it('describes active, stopped and killed fork sources', () => {
    const preamble = buildForkPreamble({ target: 'api-2', source: 'coordinator' })
    expect(preamble).toBe(
      "You are @api-2. Everything before this turn is @coordinator's memory, copied when you were started, and @coordinator is still working with its own copy — so the plans in it are not assignments to you, and anything it was part-way through it is still doing. Follow your assignment in this turn, coordinate on the board, and do not repeat @coordinator's work.",
    )
    expect(
      buildForkPreamble({ target: 'api-2', source: 'coordinator', sourceState: 'active' }),
    ).toBe(preamble)

    const stoppedPreamble = buildForkPreamble({
      target: 'successor',
      source: 'alpha',
      sourceState: 'stopped',
    })
    expect(stoppedPreamble).toContain('You are @successor.')
    expect(stoppedPreamble).toContain("@alpha's memory")
    expect(stoppedPreamble).toContain('@alpha has stopped and will not continue')
    expect(stoppedPreamble).toContain('not assignments to you')
    expect(stoppedPreamble).not.toContain('still working')
    expect(stoppedPreamble).not.toContain('still doing')

    const killedPreamble = buildForkPreamble({
      target: 'successor',
      source: 'alpha',
      sourceState: 'killed',
    })
    expect(killedPreamble).toContain('You are @successor.')
    expect(killedPreamble).toContain("@alpha's memory")
    expect(killedPreamble).toContain('@alpha has been terminated and will not continue')
    expect(killedPreamble).toContain('not assignments to you')
    expect(killedPreamble).not.toContain('still working')
    expect(killedPreamble).not.toContain('still doing')
  })

  it('distinguishes same-workspace forks from explicit artifact handoffs', () => {
    const notice = buildForkNotice({
      sourceConversationId: 'conv-1',
      workspacePath: '/repo/workspaces/beta',
      sourceWorkspacePath: '/repo/workspaces/alpha',
    })
    expect(notice.startsWith('<fork_notice>\n')).toBe(true)
    expect(notice.endsWith('\n</fork_notice>')).toBe(true)
    expect(notice).toContain('conv-1')
    expect(notice).toContain('ctx.subagents')
    expect(notice).toContain('ctx.jobs')
    expect(notice).toContain('cannot be messaged, inspected, or killed')
    expect(notice).toContain('will send you no output')
    expect(notice).toContain('/repo/workspaces/beta')
    expect(notice).toContain('/repo/workspaces/alpha')
    expect(notice.toLowerCase()).not.toContain('artifact')
    expect(notice).not.toContain('run_command')

    const sameWorkspaceNotice = buildForkNotice({
      sourceConversationId: 'conv-2',
      workspacePath: '/repo',
      sourceWorkspacePath: '/repo',
    })
    expect(sameWorkspaceNotice).toContain('/repo')
    expect(sameWorkspaceNotice).not.toContain('Source workspace path')
    expect(sameWorkspaceNotice.toLowerCase()).not.toContain('artifact')

    const explicitArtifactNotice = buildForkNotice({
      sourceConversationId: 'conv-3',
      workspacePath: '/repo/workspaces/gamma',
      oldArtifactDir: '/old/artifacts',
      newArtifactDir: '/new/artifacts',
    })
    expect(explicitArtifactNotice).toContain('/old/artifacts')
    expect(explicitArtifactNotice).toContain('/new/artifacts')
    expect(explicitArtifactNotice).toContain('/repo/workspaces/gamma')
    const importantIndex = explicitArtifactNotice.indexOf('IMPORTANT:')
    const closeIndex = explicitArtifactNotice.indexOf('</fork_notice>')
    expect(importantIndex).toBeGreaterThan(0)
    expect(closeIndex).toBeGreaterThan(importantIndex)
  })

  it('names the new model and next action for the actor and target role', () => {
    expect(
      buildModelSwitchNotice({
        actor: 'coordinator',
        model: 'deepseek/deepseek-reasoner',
        isSelf: false,
      }),
    ).toBe(
      'coordinator switched you to the model deepseek/deepseek-reasoner. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    )
    expect(
      buildModelSwitchNotice({
        actor: 'worker-1',
        model: 'deepseek/deepseek-reasoner',
        isSelf: false,
      }),
    ).toBe(
      '@worker-1 switched you to the model deepseek/deepseek-reasoner. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    )
    expect(
      buildModelSwitchNotice({
        actor: 'coordinator',
        model: 'deepseek/deepseek-reasoner',
        isSelf: true,
        targetRole: 'coordinator',
      }),
    ).toBe(
      'You switched to the model deepseek/deepseek-reasoner. Continue coordinating the swarm from where you left off.',
    )
    expect(
      buildModelSwitchNotice({
        actor: 'worker-1',
        model: 'deepseek/deepseek-reasoner',
        isSelf: true,
        targetRole: 'worker',
      }),
    ).toBe(
      'You switched to the model deepseek/deepseek-reasoner. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    )
    expect(
      buildModelSwitchNotice({
        actor: 'monitor',
        model: 'deepseek/deepseek-reasoner',
        isSelf: true,
        targetRole: 'monitor',
      }),
    ).toBe(
      'You switched to the model deepseek/deepseek-reasoner. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    )
  })

  it('includes remaining quota and reset time when available', () => {
    expect(buildQuotaWarningNotice({ model: 'mock-fast' })).toBe(
      '[quota] model mock-fast is low on quota (0% remaining) — check swarm{action:"models"} or switch models with swarm{action:"model"}.',
    )
    expect(
      buildQuotaWarningNotice({ model: 'mock-fast', remaining: '5%', resets: '12:00 UTC' }),
    ).toBe(
      '[quota] model mock-fast is low on quota (5% remaining, resets at 12:00 UTC) — check swarm{action:"models"} or switch models with swarm{action:"model"}.',
    )
  })

  it('addresses the assigned role in its system prompt', () => {
    expect(buildSystemPrompt({ role: 'coordinator', name: 'coordinator' })).toContain(
      '# You are the swarm coordinator',
    )
    expect(assembleSystemPrompt({ role: 'worker', name: 'alpha' }).fullText).toContain('alpha')
    expect(buildSystemPrompt({ role: 'monitor', name: 'monitor' })).toContain(
      '# You are the swarm monitor',
    )
    expect(
      buildSystemPrompt({
        role: 'narrator',
        name: 'narrator',
        overviewFile: '/tmp/view.json',
      }),
    ).toContain('view.json')
    expect(buildMonitorTickPrompt()).toBe('[monitor] tick: check the swarm for a stall')
  })

  it('exports the 200-byte silent-user wait reminder, marker, and head-hook notice text', () => {
    const expectedReminder =
      '[swarm] swarm_wait ends the turn without sending a visible reply to the user. Answer the user directly and end your turn without calling swarm_wait — ending your turn already parks you on the board.'
    expect(SWARM_SILENT_USER_WAIT_REMINDER).toBe(expectedReminder)
    expect(Buffer.byteLength(SWARM_SILENT_USER_WAIT_REMINDER, 'utf8')).toBe(200)
    expect(SWARM_SILENT_USER_WAIT_REMINDER_MARKER).toBe('swarm_silent_user_wait_reminder')

    expect(buildHeadHookNotice(0, 0)).toBe(
      '[board] nothing has been posted yet. Wait for messages rather than looping.',
    )
    expect(buildHeadHookNotice(5, 2)).toBe(
      '[board] the latest message is #5 (you have read up to #2). Read anything you have missed, and wait for messages when you have nothing left to do.',
    )
  })

  it('formats non-empty recovery buckets and empty-worker notices cleanly for restart recovery', () => {
    const full = buildRestartRecoveryNotice({
      head: 17,
      lastReadSeq: 12,
      interrupted: ['visuals', 'ui'],
      paused: ['budget'],
      waiting: ['engine', 'ai'],
      live: ['qa'],
      hasStoppedWorkers: true,
    })
    expect(full).toBe(
      '[board] swarm restored after host restart; swarm tools (swarm, read_board, post_message, swarm_wait) are active and the latest message is #17 (read up to #12). Interrupted mid-turn (now stopped): @visuals, @ui. Previously quota-paused (now stopped): @budget. Previously waiting (now stopped): @engine, @ai. Still live and re-attached: @qa. Stopped workers stay offline until needed. Address a worker directly via post_message to revive them.',
    )

    const empty = buildRestartRecoveryNotice({
      head: 0,
      lastReadSeq: 0,
      interrupted: [],
      paused: [],
      waiting: [],
      live: [],
    })
    expect(empty).toBe(
      '[board] swarm restored after host restart; swarm tools (swarm, read_board, post_message, swarm_wait) are active and the latest message is #0 (read up to #0).',
    )

    const stoppedFallback = buildRestartRecoveryNotice({
      head: 4,
      lastReadSeq: 4,
      interrupted: [],
      paused: [],
      waiting: [],
      live: [],
      hasStoppedWorkers: true,
    })
    expect(stoppedFallback).toContain('Stopped workers stay offline until needed')

    const locked = buildRestartRecoveryNotice({
      head: 0,
      lastReadSeq: 0,
      interrupted: [],
      paused: [],
      waiting: [],
      live: [],
      boardToolsUnlocked: false,
    })
    expect(locked).toBe(
      '[board] swarm restored after host restart; swarm tool (swarm) is active and the latest message is #0 (read up to #0).',
    )
    expect(locked).not.toContain('read_board')
    expect(locked).not.toContain('post_message')
    expect(locked).not.toContain('swarm_wait')
    expectTypeOf<RestartRecoveryNoticeOptions>().not.toBeNever()
  })
})
