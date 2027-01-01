import { expect, it } from 'vitest'
import { requestActor } from './provider.ts'
import { assertCommandWake, prompts } from './scenario.ts'

const header =
  '[board] From @coordinator. Reply address for this assignment: post_message.to=["@coordinator"].'
const assignment = '@commands ' + prompts.commands
const extra = new Map([['doc-worker', 'Review the draft.']])

it('routes a fresh assignment with a reply address and trailing board notes to its worker', () => {
  expect(
    requestActor([header + '\n\n' + assignment + '\n\n[board] Initial references'], extra),
  ).toBe('commands')
  expect(requestActor([header + '\n\n@api-reviewer ' + prompts['api-reviewer']], extra)).toBe(
    'api-reviewer',
  )
})

it('retains assignment identity across later turns and registered fork prompts', () => {
  expect(requestActor([assignment, 'Continue.'], extra)).toBe('commands')
  expect(
    requestActor(
      [
        '<fork_notice>\nFork context\n</fork_notice>\n\nYou are @doc-worker.\n\n@doc-worker Review the draft.',
      ],
      extra,
    ),
  ).toBe('doc-worker')
  expect(requestActor([header + '\n\n@doc-worker Review the draft.'], extra)).toBe('doc-worker')
  expect(requestActor(['Review the draft.'], extra)).toBe('doc-worker')
})

it('does not reclassify the coordinator on quoted, partial or unrelated board text', () => {
  expect(requestActor(['Quoted text\n\n@doc-worker Review the draft.'], extra)).toBe('coordinator')
  expect(requestActor(['Quoted text\n\n' + assignment], extra)).toBe('coordinator')
  expect(requestActor([header + '\n\n' + assignment + ' Extra.'], extra)).toBe('coordinator')
  expect(requestActor([header + '\n\n@other Other task.\n\n' + assignment], extra)).toBe(
    'coordinator',
  )
})

it('checks the current wake separately from assignment history and rejects duplicate triggers', () => {
  const initial = header + '\n\n' + assignment
  const notice =
    '[board] Messages\n(wake mode: mentions)\ntrigger: #5\n\nThe default workspace mode is inherit.\nConfirm the activation command.'
  const text = [initial, notice]
  expect(() => assertCommandWake({ text, fresh: [notice] })).not.toThrow()
  expect(() => assertCommandWake({ text, fresh: [] })).toThrow()
  expect(() => assertCommandWake({ text, fresh: [notice, notice] })).toThrow()
  expect(() => assertCommandWake({ text: [...text, notice], fresh: [notice] })).toThrow()
})
