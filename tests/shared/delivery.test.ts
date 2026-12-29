import { expect, it } from 'vitest'
import { normalizedSelectors, PostRouteSchema } from '@shared'

it('normalizes selectors before deduplicating and sorting the recipient set', () => {
  expect(normalizedSelectors([' @QA ', '@Lead', '@qa', ' @LEAD'])).toEqual(['@lead', '@qa'])
})

const selectors = ['@alpha']
const notify = { member: 'alpha', authority: 'notify' }
const review = { member: 'alpha', authority: 'review' }

it.each([
  ['one exact recipient', selectors, [notify], true],
  ['duplicate selector', ['@alpha', '@alpha'], [notify], false],
  ['duplicate target', selectors, [notify, notify], false],
  ['review without a version', selectors, [review], false],
  ['review with a version', selectors, [{ ...review, assignment_version: 1 }], true],
  ['notify with a version', selectors, [{ ...notify, assignment_version: 1 }], false],
] as const)('validates a stored route with %s', (_, selectors, targets, valid) => {
  expect(PostRouteSchema.safeParse({ selectors, targets }).success).toBe(valid)
})
