import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { extractPluginArchive, readPluginManifest } from './archive.ts'

vi.mock(import('node:child_process'), { spy: true })

it('keeps drive-qualified paths out of tar arguments for both manifest reads and extraction', () => {
  const root = mkdtempSync(join(tmpdir(), 'swarmbeat archive '))
  try {
    const archive = join(root, 'candidate.tgz')
    const destination = join(root, 'plugin stage')
    const manifest = { name: 'dsh-swarmbeat', version: '1.2.3' }
    mkdirSync(join(root, 'package'))
    mkdirSync(destination)
    writeFileSync(join(root, 'package', 'package.json'), JSON.stringify(manifest))
    const bytes = execFileSync('tar', ['-czf', '-', 'package'], { cwd: root })
    writeFileSync(archive, bytes)
    vi.mocked(execFileSync).mockClear()

    expect(readPluginManifest(archive)).toEqual(manifest)
    extractPluginArchive(archive, destination)

    expect(readFileSync(join(destination, 'package', 'package.json'), 'utf8')).toBe(
      JSON.stringify(manifest),
    )
    expect(vi.mocked(execFileSync).mock.calls.map((call) => call[1])).toEqual([
      ['-xOzf', '-', 'package/package.json'],
      ['-xzf', '-'],
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
