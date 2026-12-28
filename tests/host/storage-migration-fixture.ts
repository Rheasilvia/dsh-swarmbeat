import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { Board } from '@host/board'

export function saveV1Fixture(board: Board): void {
  board.close()
  const runtime = JSON.parse(readFileSync(board.runtimeFile, 'utf8')) as {
    format_version?: number
    legacy_through_seq?: number
    members: Record<string, { public_role?: string }>
  }
  delete runtime.format_version
  delete runtime.legacy_through_seq
  for (const member of Object.values(runtime.members)) delete member.public_role
  writeFileSync(board.runtimeFile, JSON.stringify(runtime))
  if (!existsSync(board.boardFile)) return
  const lines = readFileSync(board.boardFile, 'utf8')
    .split('\n')
    .map((line) => {
      if (!line) return line
      const row = JSON.parse(line) as { route?: unknown }
      delete row.route
      return JSON.stringify(row)
    })
  writeFileSync(board.boardFile, lines.join('\n'))
}
