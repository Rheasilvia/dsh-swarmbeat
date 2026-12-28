import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const fixture = resolve('tests/fixtures/harbor/quotas')

export function scorePatch(patch: string) {
  const dir = mkdtempSync(join(tmpdir(), 'quota-grade-'))
  const cwd = join(dir, 'app')
  const out = join(dir, 'output')
  const env = {
    PATH: process.env['PATH'],
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GRADE_DIR: out,
    TRANSFER_DIR: dir,
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env })
  try {
    mkdirSync(out)
    cpSync(join(fixture, 'environment/workspace'), cwd, { recursive: true })
    git('init', '-q', '--template=')
    git('add', '--force', '.')
    git('-c', 'user.name=Harbor', '-c', 'user.email=offline@localhost', 'commit', '-qm', 'baseline')
    writeFileSync(join(dir, 'workspace.patch'), patch)
    execFileSync('sh', [join(fixture, 'tests/test.sh')], { cwd, env })
    const checks = JSON.parse(readFileSync(join(out, 'checks.json'), 'utf8')) as Record<
      string,
      boolean
    >
    if (checks['transfer'] === false) throw new Error('Harbor patch transfer failed')
    return readFileSync(join(out, 'reward.txt'), 'utf8').trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function historicalPatch(layout: 'compact' | 'expanded') {
  return readFileSync(join(fixture, '../deliveries', layout + '.patch'), 'utf8')
}
