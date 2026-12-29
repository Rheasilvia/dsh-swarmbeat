import { expect, it } from 'vitest'
import { isVerifiableEvidenceRef } from '@shared'

it.each([
  { name: 'a label alone', ref: { label: 'report' }, valid: false },
  { name: 'a blank artifact', ref: { artifact_id: '  ' }, valid: false },
  { name: 'a zero sequence', ref: { seq: 0 }, valid: false },
  { name: 'a negative sequence', ref: { seq: -1 }, valid: false },
  { name: 'a blank artifact with zero sequence', ref: { artifact_id: '  ', seq: 0 }, valid: false },
  { name: 'a fractional sequence', ref: { seq: 1.5 }, valid: false },
  { name: 'an unsafe sequence', ref: { seq: Number.MAX_SAFE_INTEGER + 1 }, valid: false },
  { name: 'an artifact alone', ref: { artifact_id: 'file' }, valid: true },
  { name: 'the first post', ref: { seq: 1 }, valid: true },
  { name: 'the last safe post', ref: { seq: Number.MAX_SAFE_INTEGER }, valid: true },
])('classifies evidence from $name as verifiable=$valid', ({ ref, valid }) => {
  expect(isVerifiableEvidenceRef(ref)).toBe(valid)
})
