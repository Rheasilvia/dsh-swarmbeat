import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  createDshProviderToolkit,
  requireDshRuntimeProvider,
  type DshCreateMemberSessionInput,
  type DshMemberWorkspaceBindingInput,
  type DshResumeMemberSessionInput,
  type DshWorkspaceActivityItem,
} from '@host/adapter'
import * as dsh03 from '@host/adapter/dsh-03'
import * as dsh04 from '@host/adapter/dsh-04'

type WaterfallCaller = (
  event: string,
  request: unknown,
  inner: () => Promise<readonly unknown[]>,
) => Promise<readonly unknown[]>

type ParallelCaller = (event: string, request: unknown) => Promise<void>

describe.each([
  ['0.3', dsh03],
  ['0.4', dsh04],
] as const)('DSH %s adapter', (line, adapter) => {
  it('mounts its own provider and checks workspace ownership before all three host operations', async () => {
    const ctx = new Context()
    const toolkit = createDshProviderToolkit()
    const denied = new Error('assignment revoked')
    const authorizeWorkspaces = vi
      .fn(toolkit.isolation.authorizeWorkspaces)
      .mockRejectedValue(denied)
    try {
      await ctx.plugin(
        adapter.createProviderPlugin({
          ...toolkit,
          isolation: { ...toolkit.isolation, authorizeWorkspaces },
        }),
      )
      const provider = requireDshRuntimeProvider(ctx)
      expect(provider.line).toBe(line)
      const spec = { name: 'Writer' }
      const member = { name: 'Reviewer' }
      const binding = { memberName: 'Checker' }
      await expect(
        provider.createMemberSession({ spec } as DshCreateMemberSessionInput),
      ).rejects.toBe(denied)
      await expect(
        provider.resumeMemberSession({ member } as DshResumeMemberSessionInput),
      ).rejects.toBe(denied)
      await expect(
        provider.bindMemberWorkspaces(binding as DshMemberWorkspaceBindingInput),
      ).rejects.toBe(denied)
      expect(authorizeWorkspaces.mock.calls).toEqual([
        [undefined, spec.name, spec],
        [undefined, member.name, member],
        [undefined, binding.memberName, binding],
      ])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('normalizes workspace session lifecycle hooks and disposes listeners cleanly', async () => {
    const ctx = new Context()
    const provider = adapter.createProvider(createDshProviderToolkit())
    const reportActivity = vi.fn((sessionId: string): readonly DshWorkspaceActivityItem[] =>
      sessionId === 'root-active'
        ? [{ kind: 'subagent', items: [{ id: 'child-1', label: '@worker-1' }] }]
        : [],
    )
    const onSessionsStopped = vi.fn(async () => undefined)
    const onSessionsDeleted = vi.fn(async () => undefined)
    const downstream = { kind: 'turn', items: [{ id: 'root-active' }] }
    const waterfall = ctx.waterfall.bind(ctx) as unknown as WaterfallCaller
    const parallel = ctx.parallel.bind(ctx) as unknown as ParallelCaller

    try {
      expect(typeof provider.registerWorkspaceLifecycleHooks).toBe('function')
      const dispose = provider.registerWorkspaceLifecycleHooks!(ctx, {
        reportActivity,
        onSessionsStopped,
        onSessionsDeleted,
      })
      const unsubDownstream = (
        ctx.on.bind(ctx) as (
          event: string,
          listener: (
            req: { readonly sessionId: string },
            next: () => Promise<readonly unknown[]>,
          ) => Promise<readonly unknown[]>,
        ) => () => void
      )('workspace/session-activity', async (_req, next) => [downstream, ...(await next())])

      const activeResult = await waterfall(
        'workspace/session-activity',
        { sessionId: 'root-active' },
        async () => [],
      )
      expect(activeResult).toEqual([
        { kind: 'subagent', items: [{ id: 'child-1', label: '@worker-1' }] },
        downstream,
      ])

      const idleResult = await waterfall(
        'workspace/session-activity',
        { sessionId: 'root-idle' },
        async () => [],
      )
      expect(idleResult).toEqual([downstream])

      if (line === '0.3') {
        await parallel('workspace/session-stop', { sessionId: 'root-1' })
        expect(onSessionsStopped).toHaveBeenCalledWith(['root-1'])
        await parallel('workspace/session-deleted', { sessionIds: ['root-1'] })
        expect(onSessionsDeleted).not.toHaveBeenCalled()
      } else {
        await parallel('workspace/session-stop', { sessionIds: ['root-1', 'child-1'] })
        expect(onSessionsStopped).toHaveBeenCalledWith(['root-1', 'child-1'])
        await parallel('workspace/session-deleted', { sessionIds: ['root-1', 'child-1'] })
        expect(onSessionsDeleted).toHaveBeenCalledWith(['root-1', 'child-1'])
      }

      dispose()
      reportActivity.mockClear()
      onSessionsStopped.mockClear()
      onSessionsDeleted.mockClear()

      expect(
        await waterfall('workspace/session-activity', { sessionId: 'root-active' }, async () => []),
      ).toEqual([downstream])
      expect(reportActivity).not.toHaveBeenCalled()

      await parallel(
        'workspace/session-stop',
        line === '0.3' ? { sessionId: 'root-2' } : { sessionIds: ['root-2'] },
      )
      await parallel('workspace/session-deleted', { sessionIds: ['root-2'] })
      expect(onSessionsStopped).not.toHaveBeenCalled()
      expect(onSessionsDeleted).not.toHaveBeenCalled()

      unsubDownstream()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
