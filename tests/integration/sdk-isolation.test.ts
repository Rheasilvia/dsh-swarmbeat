import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertSdkSources, loadSdkTarget } from '@scripts/dsh-sdk'

const scratch: string[] = []

function partialSdk(version: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-sdk-'))
  scratch.push(dir)
  const agent = join(dir, '@deepseek-ai/dsh-agent')
  mkdirSync(agent, { recursive: true })
  writeFileSync(
    join(agent, 'package.json'),
    JSON.stringify({
      name: '@deepseek-ai/dsh-agent',
      version,
      types: 'index.d.ts',
    }),
  )
  return dir
}

afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe.each([
  ['03', '0.3.0-rc.5', '04'],
  ['04', '0.4.0-rc.1', '03'],
] as const)('DSH %s SDK', (line, version, other) => {
  it('checks real host and client declarations with the selected contract', () => {
    const sdk = loadSdkTarget(line)
    expect(sdk.version).toBe(version)
    expect(sdk.contract).toBe(resolve('types', 'dsh-' + line, 'contract-check.ts'))
    for (const specifier of [
      '@deepseek-ai/dsh-agent',
      '@deepseek-ai/dsh-session/types',
      '@deepseek-ai/dsh-client-ui-slots/client',
      '@deepseek-ai/dsh-client-store',
    ]) {
      const paths = sdk.paths[specifier]
      expect(paths).toHaveLength(1)
      expect(paths?.[0]).toContain('node_modules')
      expect(paths?.[0]).toMatch(/\.d\.ts$/)
    }
  })

  it('rejects missing, reversed and incomplete roots without borrowing peer declarations', () => {
    expect(() => loadSdkTarget(line, resolve('non-existent-sdk'))).toThrow(/dsh-agent/)
    expect(() => loadSdkTarget(line, resolve('types', 'dsh-' + other, 'node_modules'))).toThrow(
      version,
    )
    expect(() => loadSdkTarget(line, partialSdk(version))).toThrow(/dsh-agent.*index.d.ts/)
  })

  it('checks the SDK supplied to its CLI flag', () => {
    const result = spawnSync(
      process.execPath,
      [
        'scripts/typecheck-dual-sdk.ts',
        '--only',
        line,
        '--dsh' + line + '-sdk',
        resolve('types', 'dsh-' + other, 'node_modules'),
      ],
      { encoding: 'utf8' },
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('@deepseek-ai/dsh-agent@' + version)
  })

  it('checks the version of a transitive declaration without a pinned root', () => {
    const selected = loadSdkTarget(line)
    const foreign = loadSdkTarget(other)
    const agent = '@deepseek-ai/dsh-agent'
    const roots = new Map(selected.roots)
    roots.delete(agent)
    const transitive = { ...selected, roots }
    expect(() => assertSdkSources(transitive, selected.paths[agent]!)).not.toThrow()
    expect(() => assertSdkSources(transitive, foreign.paths[agent]!)).toThrow(
      'Mixed DSH ' + version + ' SDK',
    )
  })

  it('rejects transitive imports from the other installation', () => {
    const selected = loadSdkTarget(line)
    const foreign = loadSdkTarget(other)
    const agent = '@deepseek-ai/dsh-agent'
    expect(() => assertSdkSources(selected, selected.paths[agent] ?? [])).not.toThrow()
    expect(() => assertSdkSources(selected, foreign.paths[agent] ?? [])).toThrow(/dsh-agent/)
  })
})
