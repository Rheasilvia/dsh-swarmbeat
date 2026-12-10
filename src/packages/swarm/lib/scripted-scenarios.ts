import { setTimeout as sleep } from 'node:timers/promises'
import { SwarmOrchestrator } from './orchestrator.ts'
import { ScriptedSwarmAdapter } from './scripted-adapter.ts'
import type {
  RunScriptedScenarioOptions,
  RunScriptedScenarioResult,
  ScenarioSpec,
} from './scripted-types.ts'

export function buildDefaultScenarioSpec(): ScenarioSpec {
  return {
    mode: 'default',
    title: 'API and Web Delivery',
    goal: 'Implement and verify API and Web slices',
    narrator: true,
    verifier: true,
    summary: 'All delivery slices verified.',
    slices: [
      {
        name: 'api',
        label: 'Backend API',
        brief: 'Own backend API handlers and post @coordinator [done].',
        workspace: 'share',
        files: 'src/api.ts',
        check: 'api unit tests',
      },
      {
        name: 'web',
        label: 'Web Frontend',
        brief: 'Own web frontend panel and post @coordinator [done].',
        workspace: 'branch',
        files: 'src/web.tsx',
        check: 'web ui tests',
      },
    ],
  }
}

export function buildForkScenarioSpec(): ScenarioSpec {
  return {
    mode: 'fork',
    title: 'Fork Handoff Drill',
    goal: 'Prove lossless fork handoff vs fresh worker',
    forkProbe: { source: 'seed' },
    summary: 'Fork probe complete.',
    slices: [
      {
        name: 'seed',
        label: 'Seed Context',
        brief: 'Establish auth spec and post @coordinator [done].',
        seedFactText: 'The authentication header field is "X-Swarm-Auth"; the retry budget is 5.',
      },
    ],
  }
}

export function buildQuotaScenarioSpec(): ScenarioSpec {
  return {
    mode: 'quota',
    title: 'Quota Pause Recovery',
    goal: 'Recover worker from quota exhaustion via model switch',
    quotaTarget: 'worker-a',
    summary: 'Quota drill complete.',
    slices: [
      {
        name: 'worker-a',
        label: 'Resilient Worker',
        brief: 'Complete slice work despite quota limit and post @coordinator [done].',
        quotaFailOnce: true,
      },
    ],
  }
}

export function buildStallScenarioSpec(): ScenarioSpec {
  return {
    mode: 'stall',
    title: 'Stall Recovery Drill',
    goal: 'Detect waiting stall via monitor and nudge worker to finish',
    monitor: true,
    summary: 'Stall drill complete.',
    slices: [
      {
        name: 'stuck',
        label: 'Paused Worker',
        brief: 'Wait quietly until nudged, then post @coordinator [done].',
      },
    ],
  }
}

export async function runScriptedScenario(
  options: RunScriptedScenarioOptions,
): Promise<RunScriptedScenarioResult> {
  const adapter = new ScriptedSwarmAdapter({
    swarmDir: options.dir,
    workspaceRoot: options.workspaceRoot,
    taskSpec: options.spec,
    scripted: true,
  })
  const orchestrator = new SwarmOrchestrator({
    dir: options.dir,
    swarmId: options.swarmId,
    workspaceRoot: options.workspaceRoot,
    ...(options.monitorIntervalMs !== undefined
      ? { monitorIntervalMs: options.monitorIntervalMs }
      : {}),
    logger: { warn: () => {}, error: () => {} },
    adapter,
  })
  adapter.attachOrchestrator(orchestrator)

  try {
    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    await adapter.runTurn('coordinator', {
      kind: 'user',
      reason: 'user',
      text: `/agy-swarm ${options.spec.goal}`,
      messages: [],
      triggerSeq: null,
      seqs: [],
    })

    const timeoutMs = options.timeoutMs ?? 8_000
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeoutMs) {
      const narratorSettled =
        options.spec.narrator !== true ||
        (orchestrator.board.readOverviewView() !== null && adapter.hasRunningTurns() === false)
      if (orchestrator.board.finished && narratorSettled) break
      await sleep(25)
    }

    return {
      finished: orchestrator.board.finished,
      snapshot: orchestrator.board.snapshot(),
      messages: orchestrator.board.posts(),
      conversations: adapter.getConversationsSnapshot(),
    }
  } finally {
    orchestrator.close()
  }
}
