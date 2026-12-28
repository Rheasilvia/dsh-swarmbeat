import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'

const GIT_ENV_OVERRIDES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
] as const

export function runCleanGit(args: readonly string[], cwd: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of GIT_ENV_OVERRIDES) {
    Reflect.deleteProperty(env, key)
  }
  const result = spawnSync('git', [...args], { cwd, env, encoding: 'utf8' })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout
}

export function createGitRepoDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-git-'))
  runCleanGit(['init'], dir)
  runCleanGit(['config', 'user.email', 'test@example.com'], dir)
  runCleanGit(['config', 'user.name', 'Test User'], dir)
  writeFileSync(join(dir, 'tracked.txt'), 'v1\n', 'utf8')
  runCleanGit(['add', 'tracked.txt'], dir)
  runCleanGit(['commit', '-m', 'init'], dir)
  return dir
}
