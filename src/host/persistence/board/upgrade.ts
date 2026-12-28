import { join } from 'node:path'
import { normalizeLegacyMemberRole, type RuntimeMemberRecord } from '@shared'
import { BoardStorageError } from '../core/diagnostics.ts'
import { nowIso } from '../core/files.ts'
import type { BoardConversionContext } from './format.ts'
import { loadBuiltInBoardMetadata } from './metadata.ts'
import { parseBoardLogFile } from './parser.ts'

function serialize(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`)
}

export function upgradeBoardDelivery({ dir, swarmId, fromVersion }: BoardConversionContext) {
  const { roster, runtime, legacyVerifierNames } = loadBuiltInBoardMetadata({
    dir,
    membersFile: join(dir, 'members.json'),
    runtimeFile: join(dir, 'runtime.json'),
    swarmId,
    defaultCreatedAt: nowIso(),
  })
  if ((runtime.format_version ?? 1) !== fromVersion) {
    throw new BoardStorageError('migration_failed', 'runtime', 'Board source version changed.')
  }
  const { headSeq } = parseBoardLogFile(join(dir, 'board.jsonl'))
  const members: Record<string, Partial<RuntimeMemberRecord>> = { ...runtime.members }
  const native = { ...roster.members }
  let changed = false
  if (fromVersion === 1) {
    for (const [name, entry] of Object.entries(roster.members)) {
      const role = normalizeLegacyMemberRole(entry.role)
      const prior = members[name]
      if (role !== entry.role) {
        native[name] = { ...entry, role }
        changed = true
      }
      members[name] = {
        ...prior,
        public_role: prior?.public_role ?? (prior?.duty === 'verifier' ? 'verifier' : role),
        ...(legacyVerifierNames.has(name.toLowerCase()) ? { legacy_role_origin: 'verifier' } : {}),
      }
    }
  }
  return {
    ...(changed ? { 'members.json': serialize({ ...roster, members: native }) } : {}),
    'runtime.json': serialize({
      ...runtime,
      format_version: 3,
      legacy_through_seq: headSeq,
      members,
    }),
  }
}
