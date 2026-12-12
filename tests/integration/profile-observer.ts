interface ProfileContext {
  get(key: 'appReady'): { onReady(action: () => void): void }
  get(key: 'connection'): { fetch?: { register: unknown } } | undefined
  get(key: 'agySwarm'): { getSwarm(): unknown } | undefined
  get(key: 'profileContext'): { name: string }
  get(key: 'sessionQuery'): { listSessions(): Promise<unknown[]> }
  get(key: 'appExit'): (status: number) => void
  get(key: string): unknown
}

export function apply(ctx: ProfileContext) {
  ctx.get('appReady').onReady(() => {
    const swarm = ctx.get('agySwarm')
    const services = {
      commands: ctx.get('commands') !== undefined,
      subagents: ctx.get('subagents') !== undefined,
      sessions: ctx.get('sessions') !== undefined,
      connection: typeof ctx.get('connection')?.fetch?.register === 'function',
      core: swarm !== undefined,
      idle: swarm?.getSwarm() === null,
    }
    process.stderr.write(`swarmbeat-ready ${JSON.stringify(services)}\n`)
    if (ctx.get('profileContext').name === 'custom') {
      const exit = ctx.get('appExit')
      void ctx
        .get('sessionQuery')
        .listSessions()
        .then(
          (sessions) => {
            process.stdout.write(`sessions=${sessions.length}\n`)
            exit(0)
          },
          () => exit(1),
        )
    }
  })
}
