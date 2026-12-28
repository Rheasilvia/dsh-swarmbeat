import { expect, it } from 'vitest'
import { WorkspaceDescriptorSchema } from '@shared'

it('preserves private root identity, fork origin and handoff baseline across wire decoding', () => {
  const copy = {
    kind: 'share',
    id: '96fd22f0-a798-4a10-8aa7-be097255b366',
    source_id: '33dc8676-65bb-4cb4-855e-d68433d3b6b7',
    baseline_id: '39fb296d-ebf6-4985-b392-b262c12f2839',
    path: '/private/workspaces/96fd22f0-a798-4a10-8aa7-be097255b366',
    owned: true,
    worktree: false,
  }
  expect(WorkspaceDescriptorSchema.parse(copy)).toEqual(copy)
  const legacy = { kind: 'branch', path: '/legacy', owned: true, worktree: false }
  expect(WorkspaceDescriptorSchema.parse(legacy)).toEqual(legacy)
})
