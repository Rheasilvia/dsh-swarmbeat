type State =
  | 'ordinary'
  | 'unassigned'
  | 'unbound'
  | 'ready'
  | 'waiting'
  | 'submitted'
  | 'accepted'
  | 'blocked'
  | 'paused'
type Actor = 'coordinator' | 'worker' | 'verifier'
type Edge =
  | readonly ['task', id: string, assignment: number, state: State]
  | readonly [
      'done',
      call: number,
      actor: Actor,
      id: string | null,
      copies: number,
      unread: boolean,
    ]
  | readonly ['reject', call: number, id: string, cause: 'inactive' | 'verifier', copies: number]
  | readonly ['get' | 'list', call: number, tasks: string, copies: number]
  | readonly [
      'wait',
      call: number,
      actor: Actor,
      result: 'parked' | 'unread' | 'locked',
      copies: number,
    ]
  | readonly ['end', seq: number]
  | readonly ['finish', call: number, allowed: boolean, copies: number]
  | readonly ['closed', seq: number]

export type Arm = 'existing' | 'receipt' | 'guard' | 'broad' | 'compact' | 'stop'

type Cue = {
  kind: 'close' | 'assign' | 'submit' | 'guard' | 'stop'
  call: number
  copies: number
}

export function probe(edges: readonly Edge[], arm: Arm) {
  const cues: Cue[] = []
  const tasks = new Map<string, { state: State; version: number }>()
  const evidence = new Map<string, number>()
  const sent = new Set<string>()
  const offers = arm === 'receipt' || arm === 'compact'
  const allAccepted = () =>
    tasks.size > 0 && [...tasks.values()].every((t) => t.state === 'accepted')
  function emit(kind: Cue['kind'], call: number, copies: number, id = '') {
    const key = JSON.stringify([
      kind,
      id,
      id ? tasks.get(id)?.version : [...tasks].map(([name, t]) => [name, t.version]),
    ])
    if (arm !== 'receipt' && arm !== 'broad' && sent.has(key)) return false
    sent.add(key)
    cues.push({ kind, call, copies })
    return true
  }
  for (const edge of edges) {
    switch (edge[0]) {
      case 'closed':
        return cues
      case 'task': {
        const [, id, version, state] = edge
        if (state !== 'ready' || evidence.get(id) !== version) evidence.delete(id)
        tasks.set(id, { version, state })
        break
      }
      case 'done': {
        const [, call, actor, id, copies, unread] = edge
        if (!id || actor !== 'worker') break
        const task = tasks.get(id)
        if (!task || (task.state !== 'ready' && task.state !== 'unbound')) break
        evidence.set(id, task.version)
        if (offers && task.state === 'ready' && (arm === 'receipt' || !unread))
          emit('submit', call, copies, id)
        break
      }
      case 'wait': {
        const [, call, actor, result, copies] = edge
        if ((arm !== 'guard' && arm !== 'broad') || actor !== 'worker' || result !== 'parked') break
        for (const [id, task] of tasks) {
          if (task.version !== evidence.get(id)) continue
          if (task.state !== 'ready' && !(arm === 'broad' && task.state === 'unbound')) continue
          if (emit('guard', call, copies, id)) {
            if (arm === 'guard') evidence.clear()
            break
          }
        }
        break
      }
      case 'reject': {
        const [, call, id, cause, copies] = edge
        if (offers && cause === 'verifier' && tasks.get(id)?.state === 'unassigned')
          emit('assign', call, copies, id)
        break
      }
      case 'get':
      case 'list': {
        const [, call, ids, copies] = edge
        if (offers && [...tasks.keys()].some((id) => ids.includes(id)) && allAccepted())
          emit('close', call, copies)
        break
      }
      case 'end':
        if (arm === 'stop' && allAccepted()) emit('stop', edge[1], 0)
        break
    }
  }
  return cues
}
export function renderReceipt(input: string, kind: Cue['kind'], arm: Arm) {
  if (kind === 'stop' || arm === 'existing') return input
  if (kind === 'guard')
    return JSON.stringify({
      ok: true,
      parked: false,
      next_action: 'Review ready. You own this task. Check evidence and submit.',
    })
  if (arm !== 'compact' && arm !== 'receipt') return input
  const compact = arm === 'compact'
  if (kind === 'assign') {
    if (!compact) return input + ' This task is unassigned. You may reuse a Worker.'
    return input.replace(
      ' cannot own tasks. Assign a Worker and use assign_reviewer for the Verifier.',
      ' cannot own. Unassigned. Reuse Worker, assign_reviewer separately.',
    )
  }
  const view = JSON.parse(input) as Record<string, unknown>
  if (view['duplicate'] || view['next_action']) return input
  if (!compact) {
    view['next_action'] =
      kind === 'close'
        ? 'All independent reviews accepted. If delivery is ready, post [done] with to=[].'
        : 'You own this task. Check evidence, submit, then notify the Verifier.'
    return JSON.stringify(view)
  }
  if (view['open_board'] === '') delete view['open_board']
  if (kind === 'submit') {
    if (!Array.isArray(view['warnings']) || view['warnings'].length) return input
    view['warnings'] = ['Owner, submit']
  } else {
    const tasks = (view['tasks'] ?? [view['task']]) as Record<string, unknown>[]
    for (const task of tasks) {
      if (task['progress'] === null) delete task['progress']
      if (task['waiting'] === null) delete task['waiting']
    }
    view['next_action'] = 'If ready, [done] to []'
  }
  const output = JSON.stringify(view)
  return Buffer.byteLength(output) <= Buffer.byteLength(input) ? output : input
}
