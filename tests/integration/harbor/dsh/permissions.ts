interface Session {
  readonly id: string
}

interface Services {
  permissionPresets: { current(session: Session): string }
  sandboxPolicy: { resolve(request: { session: Session }): { mode: string } }
  approval: { overrideOf(session: Session): string | undefined; config: { policy?: string } }
}

interface AgentContext {
  readonly agent: { readonly session: Session }
}

type Registration =
  | ['agent/created', (event: AgentContext) => void]
  | [
      'system-prompt/assemble',
      (input: unknown, context: AgentContext, next: () => Promise<unknown>) => Promise<unknown>,
    ]

interface HarborContext {
  get<K extends keyof Services>(key: K): Services[K]
  on(...registration: Registration): void
}

interface Member {
  readonly name: string
  readonly dsh_session_id?: string
}

const required = {
  preset: 'danger-full-access',
  sandbox: 'danger-full-access',
  approval: 'never',
} as const

export function observeHarborPermissions(ctx: HarborContext) {
  const created = new Map<string, Session>()
  let invalid = false

  function requireFullAccess(session: Session) {
    if (invalid) throw new Error('Harbor trial lost DSH Full Access')
    try {
      const approval = ctx.get('approval')
      if (
        ctx.get('permissionPresets').current(session) !== required.preset ||
        ctx.get('sandboxPolicy').resolve({ session }).mode !== required.sandbox ||
        (approval.overrideOf(session) ?? approval.config.policy) !== required.approval
      ) {
        throw new Error('Harbor requires DSH Full Access')
      }
    } catch (error) {
      invalid = true
      throw error
    }
  }

  ctx.on('agent/created', ({ agent }: AgentContext) => {
    requireFullAccess(agent.session)
    created.set(agent.session.id, agent.session)
  })

  ctx.on('system-prompt/assemble', async (_, { agent }, next) => {
    requireFullAccess(agent.session)
    return next()
  })

  return (roster: readonly Member[]) => {
    if (!roster.some((member) => member.name === 'coordinator')) {
      throw new Error('Missing Harbor coordinator')
    }
    const assigned = new Set<string>()
    const members = roster.map((member) => {
      const session = member.dsh_session_id && created.get(member.dsh_session_id)
      if (!session || assigned.has(session.id)) {
        throw new Error('Missing Harbor permission evidence for ' + member.name)
      }
      requireFullAccess(session)
      assigned.add(session.id)
      return member.name
    })
    return { ...required, members }
  }
}
