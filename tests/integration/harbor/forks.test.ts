import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { observeForks } from './dsh/forks.ts'

function end(turn: number): SessionEvent {
  return {
    type: 'turn/end',
    seq: SessionSeq(turn),
    time: turn,
    data: { turn, reason: { kind: 'completed' } },
  }
}

function session(id: string, events: SessionEvent[], inheritedEventCount = 0) {
  return {
    id,
    inheritedEventCount,
    header: { isSeeded: inheritedEventCount > 0 },
    snapshotEvents: () => events,
  }
}

const coordinator = {
  name: 'coordinator',
  role: 'coordinator',
  dsh_session_id: 'root',
  fork_of: null,
} as const

function member(name: string, fork_of: string | null) {
  return { name, role: 'worker', dsh_session_id: name + '-id', fork_of } as const
}

it('checks each fork against the declared source at creation, including retired sessions', () => {
  const forks = observeForks()
  const root = [end(1)]
  forks.created(session('root', root))
  forks.created(session('retired-id', [end(2)]))
  forks.created(session('migrated-id', [end(2)], 1))
  root.push(end(3))
  forks.created(session('later-id', [end(1), end(3)], 2))
  forks.created(session('wrong-id', [end(1)], 1))
  forks.created(session('unknown-id', [end(1)], 1))
  root.push(end(4))
  expect(
    forks.evidence([
      coordinator,
      member('retired', null),
      member('migrated', 'retired'),
      member('later', 'coordinator'),
      member('wrong', 'retired'),
      member('unknown', 'missing'),
    ]),
  ).toMatchObject([
    { sourcePrefixSize: 1, samePrefix: false },
    { sourcePrefixSize: 1, samePrefix: true },
    { sourcePrefixSize: 2, samePrefix: true },
    { sourcePrefixSize: 1, samePrefix: false },
    { sourcePrefixSize: null, samePrefix: null },
  ])
})

it('distinguishes a cold child on the first turn from a claimed fork without a fork point', () => {
  const forks = observeForks()
  forks.created(session('root', []))
  forks.created(session('cold-id', []))
  forks.created(session('invalid-id', []))
  expect(
    forks.evidence([coordinator, member('cold', null), member('invalid', 'coordinator')]),
  ).toMatchObject([
    { sourcePrefixSize: 0, samePrefix: true },
    { sourcePrefixSize: 0, samePrefix: false },
  ])
})
