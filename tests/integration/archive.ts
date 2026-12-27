import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

export function readPluginManifest(archive: string): unknown {
  return JSON.parse(
    execFileSync('tar', ['-xOzf', '-', 'package/package.json'], {
      input: readFileSync(archive),
      encoding: 'utf8',
    }),
  )
}

export function extractPluginArchive(archive: string, destination: string) {
  execFileSync('tar', ['-xzf', '-'], { cwd: destination, input: readFileSync(archive) })
}
