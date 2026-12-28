import { expect, it } from 'vitest'
import { reportError } from './reports.ts'
import { assertPostFinishIsolation, type BlockedObservation } from './web/provider.ts'

it('keeps four diagnostic lines without tokens, private paths or terminal markup', () => {
  const failure = new Error(
    '\x1b[31m/tmp/home /opt/cli /Users/user/config\x1b[0m\ntoken=secret\nline 3\nline 4\nline 5',
  )
  expect(reportError(failure, { temp: '/tmp/home', dsh: '/opt/cli' })).toBe(
    '<temp> <dsh> <path>\ntoken=<redacted>\nline 3\nline 4',
  )
})

it('scrubs Windows user paths in both native and URL notation', () => {
  const reason = new Error('D:\\Users\\tester\\project C:/Users/tester/secrets')
  expect(reportError(reason, {})).toBe('<path> <path>')
})

it('requires actionable post-finish rejections both live and after a restart', () => {
  const live: BlockedObservation = {
    phase: 'live',
    guidance: true,
    unavailable: false,
    retired: [],
  }
  const restart: BlockedObservation = { ...live, phase: 'restart' }
  expect(() => assertPostFinishIsolation([live, restart])).not.toThrow()
  expect(() => assertPostFinishIsolation([restart])).toThrow()
  expect(() => assertPostFinishIsolation([{ ...live, guidance: false }, restart])).toThrow(
    /swarmit/,
  )
  expect(() => assertPostFinishIsolation([live, { ...restart, unavailable: true }])).toThrow(
    /unavailable/,
  )
})
