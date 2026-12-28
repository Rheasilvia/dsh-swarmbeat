import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import prettier from 'prettier'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

const require = createRequire(import.meta.url)
const semver = z
  .object({
    satisfies: z.function({
      input: [z.string(), z.string(), z.object({ includePrerelease: z.boolean() }).optional()],
      output: z.boolean(),
    }),
  })
  .parse(require('semver'))

async function loadWorkflow(path: string): Promise<string> {
  const source = readFileSync(path, 'utf8')
  await prettier.format(source, { parser: 'yaml' })
  return source.replaceAll('\r\n', '\n')
}

function optionalBlock(source: string, indent: number, key: string): string | undefined {
  const lines = source.split('\n')
  const prefix = ' '.repeat(indent) + key + ':'
  const start = lines.findIndex((line) => line === prefix || line.startsWith(prefix + ' '))
  if (start < 0) return undefined
  const out = [lines[start] ?? '']
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (line.trim() !== '' && !line.trimStart().startsWith('#')) {
      const lineIndent = line.length - line.trimStart().length
      if (lineIndent <= indent) break
    }
    out.push(line)
  }
  return out.join('\n').trimEnd()
}

function block(source: string, indent: number, key: string): string {
  const found = optionalBlock(source, indent, key)
  if (found === undefined)
    throw new Error(`Missing YAML block "${key}" at indent ${String(indent)}`)
  return found
}

function stripCommentLines(yaml: string): string {
  return yaml.replace(/^\s*#.*$/gm, '')
}

function stripSingleQuoted(expr: string): string {
  return expr.replace(/'(?:''|[^'])*'/g, '')
}

function findDisallowedContexts(text: string, contexts: readonly string[]): string[] {
  const pattern = new RegExp(`(?<![.\\w-])(${contexts.join('|')})\\.`, 'g')
  const found = new Set<string>()
  for (const match of text.matchAll(pattern)) {
    const ctx = match[1]
    if (ctx) found.add(ctx)
  }
  return [...found]
}

function findDisallowedInExpressions(yamlBlock: string, contexts: readonly string[]): string[] {
  const found = new Set<string>()
  for (const match of stripCommentLines(yamlBlock).matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    for (const ctx of findDisallowedContexts(stripSingleQuoted(match[1] ?? ''), contexts)) {
      found.add(ctx)
    }
  }
  return [...found]
}

function findInvalidWorkflowExpressions(file: string, source: string): string[] {
  const violations: string[] = []
  const topEnv = optionalBlock(source, 0, 'env')
  if (topEnv) {
    for (const ctx of findDisallowedInExpressions(topEnv, [
      'runner',
      'steps',
      'job',
      'jobs',
      'needs',
      'strategy',
      'matrix',
    ])) {
      violations.push(`${file}: top-level env references disallowed context "${ctx}"`)
    }
  }

  const jobsBlock = optionalBlock(source, 0, 'jobs')
  if (!jobsBlock) return violations
  for (const match of jobsBlock.matchAll(/^  ([A-Za-z_][A-Za-z0-9_-]*):/gm)) {
    const jobId = match[1]
    if (!jobId) continue
    const jobBlock = block(jobsBlock, 2, jobId)
    const jobEnv = optionalBlock(jobBlock, 4, 'env')
    if (jobEnv) {
      for (const ctx of findDisallowedInExpressions(jobEnv, ['runner', 'steps', 'job', 'jobs'])) {
        violations.push(`${file}: jobs.${jobId}.env references disallowed context "${ctx}"`)
      }
    }
    const jobIf = optionalBlock(jobBlock, 4, 'if')
    if (jobIf) {
      const expr = stripSingleQuoted(stripCommentLines(jobIf).replace(/^\s*if:\s*/, ''))
      for (const ctx of findDisallowedContexts(expr, [
        'runner',
        'steps',
        'job',
        'jobs',
        'secrets',
        'env',
        'strategy',
        'matrix',
      ])) {
        violations.push(`${file}: jobs.${jobId}.if references disallowed context "${ctx}"`)
      }
    }
  }
  return violations
}

const packageManifest = z
  .object({
    name: z.literal('dsh-swarmbeat'),
    version: z.string(),
    engines: z.object({ dsh: z.string() }),
    scripts: z.object({ check: z.string() }),
  })
  .parse(JSON.parse(readFileSync('package.json', 'utf8')))

describe('GitHub Actions candidate and release workflow contracts', () => {
  it('validates the shared setup-pnpm and run-checks composite actions against package.json#scripts.check', async () => {
    const setupSource = await loadWorkflow('.github/actions/setup-pnpm/action.yml')

    expect(setupSource).toContain('using: composite')
    expect(setupSource).toContain('uses: actions/setup-node@v7.0.0')
    expect(setupSource).toContain('npm install --global "pnpm@${{ inputs.pnpm-version }}"')
    expect(setupSource).not.toMatch(/npm install[^\n]*--ignore-scripts[^\n]*pnpm@/)
    expect(setupSource).toContain('uses: actions/cache@v6.1.0')
    expect(setupSource).toContain(
      'pnpm install --frozen-lockfile --ignore-scripts --prefer-offline',
    )

    expect(existsSync('.github/scripts/run-parallel.sh')).toBe(true)
    const runChecksSource = await loadWorkflow('.github/actions/run-checks/action.yml')
    expect(runChecksSource).toContain('using: composite')
    expect(runChecksSource).toContain('bash .github/scripts/run-parallel.sh')
    const checkSegments = packageManifest.scripts.check
      .split('&&')
      .map((part) => part.trim())
      .filter(Boolean)
    expect(checkSegments.length).toBeGreaterThanOrEqual(8)
    for (const segment of checkSegments) {
      expect(runChecksSource).toContain(segment)
    }
  })

  it('routes Check SwarmBeat through changes into parallel check and read-only host-smoke', async () => {
    const source = await loadWorkflow('.github/workflows/check.yml')

    expect(block(source, 0, 'permissions')).toBe('permissions:\n  contents: read')
    expect(source).not.toMatch(/:\s*write\b/)

    const triggers = block(source, 0, 'on')
    expect(triggers).toContain('  push:')
    expect(triggers).toContain('    branches: [main]')
    expect(triggers).toContain('  pull_request:')

    const concurrency = block(source, 0, 'concurrency')
    expect(concurrency).toContain('cancel-in-progress:')

    const changes = block(source, 2, 'changes')
    expect(changes).toContain('fetch-depth: 2')
    expect(changes).toContain('code: ${{ steps.filter.outputs.code }}')
    expect(changes).toContain('docs\\/DETAIL.*\\.md')

    const check = block(source, 2, 'check')
    expect(check).toContain('    needs: changes')
    expect(check).toContain('    if: ${{ !cancelled() }}')
    expect(check).toContain('uses: ./.github/actions/setup-pnpm')
    expect(check).toContain("if: needs.changes.outputs.code == 'false'")
    expect(check).toContain(
      'pnpm run verify:no-comments && pnpm run format:check && pnpm exec vitest run tests/integration/docs.test.ts',
    )
    expect(check).toContain("if: needs.changes.outputs.code != 'false'")
    expect(check).toContain('uses: ./.github/actions/run-checks')
    expect(check).toContain('working-directory: tests/integration/harbor/runner')
    expect(check).toContain('pip install -r requirements-offline.txt')
    expect(check).toContain('-B -m unittest discover -v')

    const hostSmoke = block(source, 2, 'host-smoke')
    expect(hostSmoke).toContain('    needs: changes')
    expect(hostSmoke).toContain("    if: needs.changes.outputs.code == 'true'")
    expect(hostSmoke).toContain('uses: ./.github/actions/setup-pnpm')
    expect(hostSmoke).toContain('actions/cache@v6.1.0')
    expect(hostSmoke).toContain('.github/workflows/candidate.yml')
    expect(hostSmoke).toContain('hosts.get("rc3")')
    expect(hostSmoke).toContain('hosts.get("rc4")')
    expect(hostSmoke).toContain('dsh-profiles.ts')
    expect(hostSmoke).toContain('profiles-rc3.jsonl')
    expect(hostSmoke).toContain('profiles-rc4.jsonl')
    expect(hostSmoke).toContain('dsh-compatibility.ts')
    expect(hostSmoke).toContain('../rc3/node_modules ../rc4/node_modules')
    expect(hostSmoke).toContain(
      'typecheck-dual-sdk.ts --dsh03-sdk ../rc3/node_modules --dsh04-sdk ../rc4/node_modules',
    )
    expect(hostSmoke).toContain('test:pack-smoke')
    expect(hostSmoke).toContain('DSH_BIN=')
    expect(hostSmoke).not.toContain('0.5.0')
    expect(hostSmoke).not.toContain('0.2.2-rc.5')
    expect(hostSmoke).not.toMatch(/\bdsh-profiles-rc\b/)
    expect(hostSmoke).not.toMatch(/\binstall-rc\b/)

    const candidateSource = await loadWorkflow('.github/workflows/candidate.yml')
    for (const match of candidateSource.matchAll(
      /- key: \S+\n\s+version: (\S+)\n\s+revision: [0-9a-f]{40}/g,
    )) {
      if (match[1]) expect(hostSmoke).not.toContain(match[1])
    }
  })

  it('runs each macOS Desktop anchor on its verified runner and Xcode pair', async () => {
    const source = await loadWorkflow('.github/workflows/candidate.yml')
    const freeze = block(source, 2, 'pack')
    const script = freeze.match(/hosts="\$\(node -e '([\s\S]+?)'\)"/)?.[1]
    if (!script) throw new Error('Missing candidate host matrix generator')
    const hosts: unknown = JSON.parse(
      execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }),
    )
    expect(hosts).toEqual([
      expect.objectContaining({ key: 'rc3', macRunner: 'macos-15', xcode: '26.3' }),
      expect.objectContaining({ key: 'rc4', macRunner: 'xcode-27', xcode: '27.3' }),
    ])
    const desktop = block(source, 2, 'desktop')
    expect(desktop).toContain(
      "runs-on: ${{ matrix.os == 'macos' && matrix.host.macRunner || matrix.os }}",
    )
    const selection = desktop.indexOf('- id: xcode')
    const cache = desktop.indexOf('- id: cache-artifacts')
    expect(selection).toBeGreaterThan(-1)
    expect(cache).toBeGreaterThan(selection)
    const toolchain = desktop.slice(selection, cache)
    expect(toolchain).toContain("if: runner.os == 'macOS'")
    expect(toolchain).toContain('XCODE_VERSION: ${{ matrix.host.xcode }}')
    expect(toolchain).toContain(
      'DEVELOPER_DIR="/Applications/Xcode_${XCODE_VERSION}.app/Contents/Developer"',
    )
    expect(toolchain).toContain('echo "DEVELOPER_DIR=$DEVELOPER_DIR" >> "$GITHUB_ENV"')
    expect(toolchain).toContain('echo "cache_suffix=-xcode-$XCODE_VERSION" >> "$GITHUB_OUTPUT"')
    expect(desktop.slice(cache)).toMatch(
      /key: dsh-host-artifacts-.*steps\.xcode\.outputs\.cache_suffix/,
    )
  })

  it('caches dependency downloads without invalid parent-directory patterns', async () => {
    const candidate = await loadWorkflow('.github/workflows/candidate.yml')
    const check = await loadWorkflow('.github/workflows/check.yml')
    for (const job of [
      block(check, 2, 'host-smoke'),
      block(candidate, 2, 'web'),
      block(candidate, 2, 'desktop'),
      block(candidate, 2, 'compatibility'),
    ]) {
      expect(job).not.toMatch(/path: \.\.\//)
      expect(job).toContain('path: ${{ runner.temp }}/dsh-npm/_cacache')
      expect(job).toContain('npm_config_cache: ${{ runner.temp }}/dsh-npm')
    }
    const desktop = block(candidate, 2, 'desktop')
    expect(desktop).toContain('electron_config_cache: ${{ runner.temp }}/electron-cache')
  })

  it('enforces read-only dual-anchor 12-run GUI and 12-profile verification across candidate.yml', async () => {
    const source = await loadWorkflow('.github/workflows/candidate.yml')

    expect(block(source, 0, 'permissions')).toBe('permissions:\n  contents: read')
    expect(source).not.toMatch(/:\s*write\b/)

    const triggers = block(source, 0, 'on')
    expect(triggers).toContain('  workflow_dispatch:')
    expect(triggers).toContain('  pull_request:')
    expect(triggers).toContain('types: [labeled]')
    expect(triggers).toContain('bypass_host_cache:')

    const concurrency = block(source, 0, 'concurrency')
    expect(concurrency).toContain('cancel-in-progress:')
    expect(concurrency).toContain('workflow_call')

    const pack = block(source, 2, 'pack')
    expect(pack).toContain(
      "if: github.event_name != 'pull_request' || github.event.label.name == 'verify-candidate'",
    )
    expect(pack).toContain('uses: ./.github/actions/setup-pnpm')
    expect(pack).toContain('uses: ./.github/actions/run-checks')
    expect(pack).toContain('hosts: ${{ steps.freeze.outputs.hosts }}')

    const callOutputs = block(triggers, 4, 'outputs')
    for (const name of ['version', 'archive', 'sha256']) {
      expect(callOutputs).toContain(`value: \${{ jobs.pack.outputs.${name} }}`)
    }

    const hosts = [
      ...source.matchAll(/- key: (\S+)\n\s+version: (\S+)\n\s+revision: ([0-9a-f]{40})/g),
    ].map((match) => ({ key: match[1] ?? '', version: match[2] ?? '', revision: match[3] ?? '' }))

    expect(hosts).toEqual([
      {
        key: 'rc3',
        version: '0.3.0-rc.5',
        revision: '42235f1263a2e7bd2e07617d27f498dcbb77a261',
      },
      {
        key: 'rc4',
        version: '0.4.0-rc.1',
        revision: 'a27af8b2726eccfcbdbffc1c79b5100248bb81bc',
      },
    ])
    for (const host of hosts) {
      expect(
        semver.satisfies(host.version, packageManifest.engines.dsh, { includePrerelease: true }),
        host.version,
      ).toBe(true)
      expect(semver.satisfies(host.version, packageManifest.engines.dsh), host.version).toBe(true)
    }
    expect(
      semver.satisfies('0.2.2-rc.5', packageManifest.engines.dsh, { includePrerelease: true }),
    ).toBe(false)
    expect(
      semver.satisfies('0.5.0', packageManifest.engines.dsh, { includePrerelease: true }),
    ).toBe(false)
    expect(
      semver.satisfies('0.4.1-rc.1', packageManifest.engines.dsh, { includePrerelease: true }),
    ).toBe(true)
    expect(semver.satisfies('0.4.1-rc.1', packageManifest.engines.dsh)).toBe(false)
    expect(
      semver.satisfies('0.4.0-rc.1.preview', packageManifest.engines.dsh, {
        includePrerelease: true,
      }),
    ).toBe(true)
    expect(semver.satisfies('0.4.0-rc.1.preview', packageManifest.engines.dsh)).toBe(true)
    expect(3 * hosts.length * 2).toBe(12)
    expect(hosts.length * 6).toBe(12)

    const web = block(source, 2, 'web')
    expect(web).toContain('    needs: pack')
    expect(web).toContain('      fail-fast: false')
    expect(web).toContain('        os: [ubuntu-24.04, macos-15, windows-2025]')
    expect(web).toContain('        host: ${{ fromJSON(needs.pack.outputs.hosts) }}')
    expect(web).toContain('pnpm run test:web')
    expect(web).toContain('"$GITHUB_SHA" "$REVISION"')
    expect(web).toContain('tests/integration/dsh-profiles.ts')
    expect(web).toContain('tests/integration/dual-anchor/run.ts')
    expect(web).toContain('--suites boundaries')
    expect(web).toContain('name: diagnostics-web-${{ matrix.os }}-${{ matrix.host.key }}')
    expect(web).toContain('name: reports-web-${{ matrix.os }}-${{ matrix.host.key }}')

    const desktop = block(source, 2, 'desktop')
    expect(desktop).toContain('    needs: pack')
    expect(desktop).toContain('      fail-fast: false')
    expect(desktop).toContain('        os: [ubuntu-24.04, macos, windows-2025]')
    expect(desktop).toContain('        host: ${{ fromJSON(needs.pack.outputs.hosts) }}')
    expect(desktop).toContain('CHROME_DEVEL_SANDBOX=')
    expect(desktop).toContain('if: inputs.bypass_host_cache != true')
    expect(desktop).toContain('--diff-filter=d')
    expect(desktop).toContain('pnpm run test:desktop')
    expect(desktop).toContain('landlock-run')
    expect(desktop).toContain('--probe')
    expect(desktop).toContain('pnpm run test:pack-smoke ../candidate/*.tgz')
    expect(desktop).toContain('sources-${KEY}-12.log')
    expect(desktop).toContain('sources-${KEY}-11.log')
    expect(desktop).not.toContain('@deepseek-ai/dsh@0.2.2-rc.5')
    expect(desktop).toContain('name: diagnostics-desktop-${{ matrix.os }}-${{ matrix.host.key }}')
    expect(desktop).toContain('name: reports-desktop-${{ matrix.os }}-${{ matrix.host.key }}')

    const compatibility = block(source, 2, 'compatibility')
    expect(compatibility).toContain('    needs: pack')
    expect(compatibility).toContain('    runs-on: ubuntu-24.04')
    expect(compatibility).toContain(
      'pnpm exec tsx tests/integration/dsh-compatibility.ts ../candidate/*.tgz 0.2.2-rc.5,0.5.0 ../rc3/node_modules ../rc4/node_modules > ../reports/compatibility.json',
    )
    expect(compatibility).toContain(
      'pnpm exec tsx scripts/typecheck-dual-sdk.ts --dsh03-sdk ../rc3/node_modules --dsh04-sdk ../rc4/node_modules',
    )
    expect(compatibility).toContain('name: reports-compatibility')

    const verify = block(source, 2, 'verify')
    expect(verify).toContain('    needs: [web, desktop, compatibility]')
    expect(verify).toContain('node scripts/release.ts candidate/*.tgz reports --cross-platform')
  })

  it('gates OIDC provenance publish and official GitHub Release behind preflight, candidate.yml and release environment', async () => {
    const source = await loadWorkflow('.github/workflows/release.yml')

    expect(block(source, 0, 'permissions')).toBe('permissions:\n  contents: read')
    const triggers = block(source, 0, 'on')
    expect(triggers).toContain('  workflow_dispatch:')
    expect(triggers).toContain('      version:')
    expect(triggers).toContain('        required: true')
    expect(triggers).toContain('        type: string')
    expect(triggers).toContain('      bypass_host_cache:')
    expect(triggers).not.toMatch(/^\s{2}(?:push|pull_request|workflow_call):/m)

    const preflight = block(source, 2, 'preflight')
    expect(preflight).not.toMatch(/:\s*write\b/)
    expect(preflight).not.toContain('secrets.NPM_TOKEN')
    expect(preflight).toContain('GITHUB_REF')
    expect(preflight).toContain('refs/heads/main')
    expect(preflight).toContain('fetch-depth: 0')
    expect(preflight).toContain('persist-credentials: false')
    expect(preflight).toContain('^[0-9]+\\.[0-9]+\\.[0-9]+$')
    expect(preflight).toContain('git rev-parse -q --verify "refs/tags/v')
    expect(preflight).toContain('gh release view "v')
    expect(preflight).toContain('npm view "dsh-swarmbeat@')

    const candidate = block(source, 2, 'candidate')
    expect(candidate).toContain('    needs: preflight')
    expect(candidate).toContain('    uses: ./.github/workflows/candidate.yml')
    expect(candidate).toContain('      bypass_host_cache: ${{ inputs.bypass_host_cache }}')
    expect(block(candidate, 4, 'permissions')).toBe('    permissions:\n      contents: read')
    expect(candidate).not.toMatch(/:\s*write\b/)

    const publish = block(source, 2, 'publish')
    expect(publish).toContain('    needs: [preflight, candidate]')
    expect(publish).toContain('    environment: release')
    expect(block(publish, 4, 'permissions')).toBe(
      '    permissions:\n      id-token: write\n      contents: write',
    )
    expect(publish).toContain("node-version: '24.24.0'")
    expect(publish).not.toContain('registry-url:')
    expect(publish).toContain('npm_supports_oidc()')
    expect(publish).toContain('npm install --global npm@11')
    expect(publish).toContain('sha256sum -c')
    expect(publish).toContain('CANDIDATE_SHA256')
    expect(publish).toContain('NPM_TOKEN: ${{ secrets.NPM_TOKEN }}')
    expect(publish).toContain('env "npm_config_//registry.npmjs.org/:_authToken=${NPM_TOKEN}"')
    expect(publish).toContain(
      'npm publish "./candidate/${ARCHIVE}" --access public --provenance --registry https://registry.npmjs.org',
    )
    expect(publish).not.toContain('npm publish "candidate/')
    expect(publish).toContain('engines.dsh')
    expect(publish).toContain('.github/workflows/candidate.yml')
    expect(publish).toContain('new Map(')
    expect(publish).toContain('hosts.length * 12')
    expect(publish).toContain('${dsh_sources}')
    const candidateSource = await loadWorkflow('.github/workflows/candidate.yml')
    for (const match of candidateSource.matchAll(
      /- key: \S+\n\s+version: (\S+)\n\s+revision: [0-9a-f]{40}/g,
    )) {
      if (match[1]) expect(publish).not.toContain(match[1])
    }
    expect(publish).toContain('gh release create "v${TARGET_VERSION}"')
    expect(publish).toContain('--target "$GITHUB_SHA"')
    expect(publish).toContain('--latest')
    expect(publish).not.toContain('--prerelease')
    expect(publish).toContain('.tgz.sha256')
    expect(publish).toContain(
      'curl -fsS -X PUT "https://registry.npmmirror.com/-/package/dsh-swarmbeat/syncs" || echo "::warning::',
    )
  })

  it('validates all workflow/action YAML, shell scripts, and GitHub Actions expression contexts', async () => {
    const workflowFiles = readdirSync('.github/workflows')
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
      .sort()
    expect(workflowFiles.length).toBeGreaterThanOrEqual(3)

    for (const name of workflowFiles) {
      const path = `.github/workflows/${name}`
      const source = await loadWorkflow(path)
      expect(findInvalidWorkflowExpressions(path, source)).toEqual([])
    }

    const actionDirs = readdirSync('.github/actions', { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && existsSync(`.github/actions/${entry.name}/action.yml`),
      )
      .map((entry) => entry.name)
      .sort()
    expect(actionDirs.length).toBeGreaterThanOrEqual(2)

    for (const name of actionDirs) {
      await loadWorkflow(`.github/actions/${name}/action.yml`)
    }

    const shellScripts = readdirSync('.github/scripts')
      .filter((name) => name.endsWith('.sh'))
      .sort()
    expect(shellScripts.length).toBeGreaterThanOrEqual(1)

    for (const name of shellScripts) {
      execFileSync('bash', ['-n', `.github/scripts/${name}`])
    }
  })

  it('rejects disallowed workflow expression contexts while permitting valid ones', () => {
    const sample = [
      'name: Sample',
      'env:',
      '  BAD_TOP: ${{ needs.a.outputs.b }}',
      'jobs:',
      '  guard:',
      "    if: runner.os == 'Linux'",
      '    runs-on: ubuntu-24.04',
      '  desktop:',
      '    env:',
      '      BAD_JOB: ${{ runner.temp }}',
      '      TOKEN: ${{ secrets.NPM_TOKEN }}',
      "      QUOTED: ${{ 'runner.temp' }}",
      '      NESTED: ${{ github.event.job.id }}',
      '    steps:',
      '      - run: echo ok',
      '        env:',
      '          GOOD_STEP: ${{ runner.temp }}',
    ].join('\n')

    expect(findInvalidWorkflowExpressions('sample.yml', sample)).toEqual([
      'sample.yml: top-level env references disallowed context "needs"',
      'sample.yml: jobs.guard.if references disallowed context "runner"',
      'sample.yml: jobs.desktop.env references disallowed context "runner"',
    ])
  })
})
