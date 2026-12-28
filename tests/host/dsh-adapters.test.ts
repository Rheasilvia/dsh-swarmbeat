import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  createDshProviderToolkit,
  requireDshRuntimeProvider,
  type DshCreateMemberSessionInput,
  type DshMemberWorkspaceBindingInput,
  type DshResumeMemberSessionInput,
} from '@host/adapter'
import * as dsh03 from '@host/adapter/dsh-03'
import * as dsh04 from '@host/adapter/dsh-04'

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
})
