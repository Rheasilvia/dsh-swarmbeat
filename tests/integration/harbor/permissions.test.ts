import { expect, it } from 'vitest'
import { observeHarborPermissions } from './dsh/permissions.ts'

function harborTrial() {
  type Input = { agent: { session: { id: string } } }
  const observed = new Set<(event: Input) => void>()
  const assemblies = new Set<
    (content: unknown, context: Input, next: () => Promise<unknown>) => Promise<unknown>
  >()
  const services = {
    permissionPresets: { current: () => 'danger-full-access' },
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    approval: { overrideOf: (): string | undefined => 'never', config: { policy: 'ask' } },
  }
  const receipt = observeHarborPermissions({
    get: (key) => services[key],
    on: (...registration) => {
      if (registration[0] === 'agent/created') observed.add(registration[1])
      else assemblies.add(registration[1])
    },
  })
  return {
    services,
    create(id: string) {
      for (const listener of observed) listener({ agent: { session: { id } } })
    },
    async assemble(id: string) {
      for (const listener of assemblies) {
        await listener({}, { agent: { session: { id } } }, () => Promise.resolve({}))
      }
    },
    receipt,
  }
}

const roster = [
  { name: 'coordinator', dsh_session_id: 'root' },
  { name: 'reviewer', dsh_session_id: 'child' },
]

it('records Full Access only for verified Harbor members without exposing session IDs', () => {
  const trial = harborTrial()
  trial.create('root')
  trial.create('child')
  expect(trial.receipt(roster)).toEqual({
    preset: 'danger-full-access',
    sandbox: 'danger-full-access',
    approval: 'never',
    members: ['coordinator', 'reviewer'],
  })
})

it.each(['preset', 'sandbox', 'approval'] as const)(
  'invalidates a trial when the child loses the required %s even after rollback',
  (knob) => {
    const trial = harborTrial()
    trial.create('root')
    if (knob === 'preset') trial.services.permissionPresets.current = () => 'auto'
    if (knob === 'sandbox')
      trial.services.sandboxPolicy.resolve = () => ({ mode: 'workspace-write' })
    if (knob === 'approval') trial.services.approval.overrideOf = () => 'ask'
    expect(() => trial.create('child')).toThrow(/Full Access/)
    expect(() => trial.receipt(roster.slice(0, 1))).toThrow(/Full Access/)
  },
)

it('requires a verified coordinator and a distinct verified session per member', () => {
  const trial = harborTrial()
  trial.create('root')
  expect(() => trial.receipt(roster)).toThrow(/reviewer/)
  expect(() => trial.receipt([])).toThrow(/coordinator/)
  expect(() =>
    trial.receipt(roster.map((member) => ({ ...member, dsh_session_id: 'root' }))),
  ).toThrow(/reviewer/)
})

it('uses the effective approval default only when no override is present', () => {
  const trial = harborTrial()
  trial.services.approval.overrideOf = () => undefined
  trial.services.approval.config.policy = 'never'
  trial.create('root')
  trial.services.approval.overrideOf = () => 'ask'
  expect(() => trial.create('child')).toThrow(/Full Access/)
})

it('rejects a permission downgrade before another model step and keeps the trial invalid', async () => {
  const trial = harborTrial()
  trial.create('root')
  trial.create('child')
  await trial.assemble('child')
  trial.services.approval.overrideOf = () => 'ask'
  await expect(trial.assemble('child')).rejects.toThrow(/Full Access/)
  trial.services.approval.overrideOf = () => 'never'
  expect(() => trial.receipt(roster)).toThrow(/Full Access/)
})

it('checks effective permissions again before issuing the receipt', () => {
  const trial = harborTrial()
  trial.create('root')
  trial.create('child')
  trial.services.sandboxPolicy.resolve = () => ({ mode: 'workspace-write' })
  expect(() => trial.receipt(roster)).toThrow(/Full Access/)
})
