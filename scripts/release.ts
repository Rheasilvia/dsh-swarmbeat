import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'

const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

function inventory(archive: string) {
  const tar = (...args: string[]) => execFileSync('tar', args, { encoding: 'utf8' }).trim()
  const entries = ['index', 'tools', 'commands', 'client']
  const files = [
    'package.json',
    'LICENSE',
    'README.md',
    'README.zh.md',
    'assets/icon.svg',
    'cordis.patch.yml',
    'docs/DETAIL.md',
    'docs/DETAIL.zh.md',
    ...['', 'tools/', 'commands/'].flatMap((dir) =>
      ['en', 'zh'].map((lang) => `locale/${dir}${lang}.json`),
    ),
    ...entries.flatMap((entry) => {
      const js = `lib/${entry}.js`
      const types = `lib/types/${entry === 'client' ? 'client/index' : entry}.d.ts`
      return [js, js + '.map', types, types + '.map']
    }),
  ].sort()
  assert.deepEqual(
    tar('-tzf', archive).split('\n').sort(),
    files.map((file) => 'package/' + file),
    'Unexpected archive contents',
  )
  assert(
    tar('-tvzf', archive)
      .split('\n')
      .every((entry) => entry.startsWith('-')),
    'Archive must contain only regular files',
  )
  for (const file of files) {
    if (file === 'package.json') continue
    const packed = execFileSync('tar', ['-xOzf', archive, 'package/' + file])
    assert(
      packed.length && packed.equals(readFileSync(file)),
      `Stale or empty archive file ${file}`,
    )
  }
  const pkg = z
    .looseObject({
      name: z.literal('dsh-swarmbeat'),
      version: z.string(),
      scripts: z.record(z.string(), z.string()),
    })
    .parse(JSON.parse(readFileSync('package.json', 'utf8')))
  delete pkg.scripts['prepare']
  assert.deepEqual(
    JSON.parse(tar('-xOzf', archive, 'package/package.json')),
    pkg,
    'Unexpected packed manifest',
  )
  return {
    name: pkg.name,
    version: pkg.version,
    revision: existsSync('.git')
      ? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
      : null,
    lockSha256: digest('pnpm-lock.yaml'),
    sha256: digest(archive),
    files,
  }
}

const versions = { rc: '0.2.2-rc.5', base: '0.2.3-alpha.4', alpha: '0.3.0-alpha.1' }

function verifyEvidence(dir: string, candidate: ReturnType<typeof inventory>) {
  const failures: string[] = []
  function check(file: string, validate: (content: string) => void) {
    const path = resolve(dir, file)
    if (!existsSync(path)) {
      failures.push(`${file} missing`)
      return
    }
    try {
      validate(readFileSync(path, 'utf8').trim())
    } catch {
      failures.push(`${file} failed or does not match this candidate`)
    }
  }

  const sha256 = z.literal(candidate.sha256)
  const pluginVersion = z.literal(candidate.version)
  const launch = z.object({
    ready: z.literal(true),
    passed: z.literal(true),
    operation: z.literal(true),
    exit: z.literal(0),
  })
  for (const [key, dsh] of Object.entries(versions)) {
    for (const profile of ['web', 'desktop']) {
      check(`${profile}-${key}/report.json`, (content) => {
        const report = z
          .object({
            sha256,
            revision: z.literal(candidate.revision),
            profile: z.literal(profile),
            dsh: z.literal(dsh),
            desktop: profile === 'desktop' ? z.literal(dsh) : z.undefined().optional(),
            plugin: z.object({ name: z.literal(candidate.name), version: pluginVersion }),
            result: z.literal('pass'),
            steps: z.array(z.string()),
          })
          .parse(JSON.parse(content))
        const required = [
          'enabled',
          'goal',
          'parked',
          'waiting',
          'board',
          'members',
          'member-chat',
          'graph',
          'overview',
          'finished',
          'disabled',
          're-enabled',
          'history',
          'reopened',
          'second-round',
          'uninstalled',
        ]
        if (key === 'alpha')
          required.push(
            'panel-waiting',
            'panel-running',
            'panel-done',
            'panel-re-enabled',
            'panel-history',
          )
        if (profile === 'desktop')
          required.push(
            'uninitialized',
            'installed',
            'read-only-events',
            'cli-installed',
            'web-unchanged',
          )
        assert(required.every((step) => report.steps.includes(step)))
      })
    }
    check(`profiles-${key}.jsonl`, (content) => {
      const row = z.object({
        sha256,
        pluginVersion,
        version: z.literal(dsh),
        profile: z.string(),
        install: z.literal(true),
        loaded: launch,
        remove: z.literal(true),
        restored: launch,
      })
      const profiles = content.split(/\r?\n/).map((line) => row.parse(JSON.parse(line)).profile)
      const expected = ['acp', 'custom', 'headless', 'sdk', 'sdk-minimal']
      if (key === 'alpha') expected.push('sdk-preset')
      assert.deepEqual(profiles.sort(), expected)
    })
  }

  for (const major of [11, 12]) {
    check(`sources-${major}.log`, (content) => {
      const lines = content.split(/\r?\n/)
      assert(lines[0]?.includes(`pnpm ${major}.`))
      assert.equal(lines[1], `Git ${candidate.revision} · archive SHA-256 ${candidate.sha256}`)
      for (const source of [
        'registry',
        'HTTP',
        'archive',
        'directory',
        'source DSH + directory',
        'Git',
      ]) {
        assert(lines.includes(`Testing ${source} with DSH ${versions.base}`))
        assert(
          lines.includes(
            `PASS ${source} · ${candidate.name}@${candidate.version} · host, client module, remove, restart`,
          ),
        )
      }
    })
  }
  if (!candidate.revision) failures.push('Run from the clean Git checkout that built this archive')
  if (failures.length) throw new Error(failures.join('\n'))
}

function main() {
  const [archive, mode] = process.argv.slice(2)
  assert(archive && mode, 'Usage: node scripts/release.ts ARCHIVE (--inventory | RESULTS_DIR)')
  const candidate = inventory(resolve(archive))
  if (mode !== '--inventory') verifyEvidence(mode, candidate)
  console.log(
    JSON.stringify(
      { mode: mode === '--inventory' ? 'inventory' : 'local dry run', ...candidate },
      null,
      2,
    ),
  )
}

try {
  main()
} catch (error) {
  console.error('BLOCKED', error instanceof Error ? error.message : 'Unexpected failure')
  process.exitCode = 1
}
