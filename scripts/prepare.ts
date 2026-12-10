import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

function runPnpmStep(args: readonly string[]): number {
  const result = spawnSync('pnpm', [...args], {
    cwd: process.cwd(),
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (result.error !== undefined) {
    throw result.error
  }
  return result.status ?? 1
}

function main(): void {
  const buildStatus = runPnpmStep(['run', 'build'])
  if (buildStatus !== 0) {
    process.exitCode = buildStatus
    return
  }

  if (existsSync(join(process.cwd(), '.git'))) {
    const huskyStatus = runPnpmStep(['exec', 'husky'])
    if (huskyStatus !== 0) {
      process.exitCode = huskyStatus
    }
  }
}

main()
