import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import prettier from 'prettier'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue }

function indentOf(line: string): number {
  let count = 0
  while (count < line.length) {
    const ch = line[count]
    if (ch === ' ') {
      count++
      continue
    }
    if (ch === '\t') {
      throw new Error(`Tabs are forbidden in YAML indentation: ${line}`)
    }
    break
  }
  return count
}

function skipIgnorable(lines: readonly string[], start: number): number {
  let index = start
  while (index < lines.length) {
    const trimmed = (lines[index] ?? '').trim()
    if (trimmed === '' || trimmed.startsWith('#')) {
      index++
      continue
    }
    break
  }
  return index
}

function splitKeyValue(text: string): { key: string; rest: string } | null {
  let quote: "'" | '"' | null = null
  let exprDepth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote !== null) {
      if (quote === '"' && ch === '\\') {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '$' && text.slice(i, i + 3) === '${{') {
      exprDepth++
      i += 2
      continue
    }
    if (exprDepth > 0 && ch === '}' && text[i + 1] === '}') {
      exprDepth--
      i++
      continue
    }
    if (exprDepth === 0 && ch === ':') {
      const next = text[i + 1]
      if (next === undefined || next === ' ') {
        const rawKey = text.slice(0, i).trim()
        const key =
          (rawKey.startsWith("'") && rawKey.endsWith("'")) ||
          (rawKey.startsWith('"') && rawKey.endsWith('"'))
            ? rawKey.slice(1, -1)
            : rawKey
        return { key, rest: text.slice(i + 1).trim() }
      }
    }
  }
  return null
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? ''
    if (quote !== null) {
      current += ch
      if (quote === '"' && ch === '\\' && i + 1 < text.length) {
        i++
        current += text[i] ?? ''
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === '[' || ch === '{') {
      depth++
      current += ch
      continue
    }
    if (ch === ']' || ch === '}') {
      depth--
      current += ch
      continue
    }
    if (depth === 0 && ch === delimiter) {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim().length > 0) {
    parts.push(current.trim())
  }
  return parts
}

function parseInlineValue(raw: string): YamlValue {
  const text = raw.trim()
  if (text === '' || text === 'null' || text === '~') return null
  if (text === 'true') return true
  if (text === 'false') return false
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text)
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replaceAll("''", "'")
  }
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    return z.string().parse(JSON.parse(text))
  }
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim()
    if (inner === '') return []
    return splitTopLevel(inner, ',').map((part) => parseInlineValue(part))
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const inner = text.slice(1, -1).trim()
    const result: Record<string, YamlValue> = {}
    if (inner === '') return result
    for (const entry of splitTopLevel(inner, ',')) {
      const split = splitKeyValue(entry)
      if (!split) throw new Error(`Invalid flow mapping entry: ${entry}`)
      result[split.key] = parseInlineValue(split.rest)
    }
    return result
  }
  return text
}

function parseLiteralBlock(
  lines: readonly string[],
  start: number,
  parentIndent: number,
  chomp: '|' | '|-',
): { value: string; next: number } {
  let index = start
  let blockIndent: number | null = null
  const collected: string[] = []
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '') {
      collected.push('')
      index++
      continue
    }
    const lineIndent = indentOf(line)
    if (blockIndent === null) {
      if (lineIndent <= parentIndent) break
      blockIndent = lineIndent
    }
    if (lineIndent < blockIndent) break
    collected.push(line.slice(blockIndent))
    index++
  }
  while (collected.length > 0 && collected[collected.length - 1] === '') {
    collected.pop()
  }
  const joined = collected.join('\n')
  return {
    value: chomp === '|-' ? joined : joined.length > 0 ? joined + '\n' : '',
    next: index,
  }
}

function parseBlock(
  lines: readonly string[],
  start: number,
  expectedIndent: number,
): { value: YamlValue; next: number } {
  const first = skipIgnorable(lines, start)
  if (first >= lines.length) return { value: null, next: first }
  const firstLine = lines[first] ?? ''
  const indent = indentOf(firstLine)
  if (indent < expectedIndent) return { value: null, next: first }
  const trimmed = firstLine.slice(indent)
  if (trimmed === '-' || trimmed.startsWith('- ')) {
    return parseSequence(lines, first, indent)
  }
  return parseMapping(lines, first, indent)
}

function parseValueForKey(
  lines: readonly string[],
  lineIndex: number,
  keyIndent: number,
  rest: string,
): { value: YamlValue; next: number } {
  if (rest === '|' || rest === '|-') {
    return parseLiteralBlock(lines, lineIndex + 1, keyIndent, rest)
  }
  if (rest.length > 0) {
    return { value: parseInlineValue(rest), next: lineIndex + 1 }
  }
  const nextLineIndex = skipIgnorable(lines, lineIndex + 1)
  if (nextLineIndex >= lines.length) return { value: null, next: nextLineIndex }
  const nextLine = lines[nextLineIndex] ?? ''
  const nextIndent = indentOf(nextLine)
  const nextTrimmed = nextLine.slice(nextIndent)
  if (nextIndent > keyIndent) {
    return parseBlock(lines, nextLineIndex, nextIndent)
  }
  if (nextIndent === keyIndent && (nextTrimmed === '-' || nextTrimmed.startsWith('- '))) {
    return parseSequence(lines, nextLineIndex, nextIndent)
  }
  return { value: null, next: nextLineIndex }
}

function parseMapping(
  lines: readonly string[],
  start: number,
  baseIndent: number,
  initial: Record<string, YamlValue> = {},
): { value: Record<string, YamlValue>; next: number } {
  const result: Record<string, YamlValue> = { ...initial }
  let index = start
  while (index < lines.length) {
    index = skipIgnorable(lines, index)
    if (index >= lines.length) break
    const line = lines[index] ?? ''
    const indent = indentOf(line)
    if (indent < baseIndent) break
    if (indent > baseIndent) {
      throw new Error(`Unexpected indentation at line ${String(index + 1)}: ${line}`)
    }
    const content = line.slice(indent)
    if (content === '-' || content.startsWith('- ')) break
    const split = splitKeyValue(content)
    if (!split) {
      throw new Error(`Expected YAML mapping entry at line ${String(index + 1)}: ${line}`)
    }
    const parsed = parseValueForKey(lines, index, indent, split.rest)
    result[split.key] = parsed.value
    index = parsed.next
  }
  return { value: result, next: index }
}

function parseSequence(
  lines: readonly string[],
  start: number,
  baseIndent: number,
): { value: YamlValue[]; next: number } {
  const items: YamlValue[] = []
  let index = start
  while (index < lines.length) {
    index = skipIgnorable(lines, index)
    if (index >= lines.length) break
    const line = lines[index] ?? ''
    const indent = indentOf(line)
    if (indent < baseIndent) break
    if (indent > baseIndent) {
      throw new Error(`Unexpected sequence indentation at line ${String(index + 1)}: ${line}`)
    }
    const content = line.slice(indent)
    if (content !== '-' && !content.startsWith('- ')) break
    const afterDash = content === '-' ? '' : content.slice(2)
    if (afterDash.trim() === '') {
      const nextIndex = skipIgnorable(lines, index + 1)
      if (nextIndex < lines.length && indentOf(lines[nextIndex] ?? '') > baseIndent) {
        const nested = parseBlock(lines, nextIndex, indentOf(lines[nextIndex] ?? ''))
        items.push(nested.value)
        index = nested.next
      } else {
        items.push(null)
        index = nextIndex
      }
      continue
    }
    const split = splitKeyValue(afterDash)
    if (split) {
      const itemIndent = baseIndent + 2
      const firstValue = parseValueForKey(lines, index, itemIndent, split.rest)
      const mapped = parseMapping(lines, firstValue.next, itemIndent, {
        [split.key]: firstValue.value,
      })
      items.push(mapped.value)
      index = mapped.next
      continue
    }
    items.push(parseInlineValue(afterDash))
    index++
  }
  return { value: items, next: index }
}

async function loadWorkflowYaml(path: string): Promise<YamlValue> {
  const source = readFileSync(path, 'utf8')
  await prettier.format(source, { parser: 'yaml' })
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  const parsed = parseBlock(lines, 0, 0)
  return parsed.value
}

const stepSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  run: z.string().optional(),
})

const packageManifest = z
  .object({
    name: z.literal('dsh-swarmbeat'),
    version: z.string(),
    engines: z.object({ dsh: z.string() }),
  })
  .parse(JSON.parse(readFileSync('package.json', 'utf8')))

describe('GitHub Actions release and candidate workflow contracts', () => {
  it('exposes reusable read-only 4-host 24-run verification in candidate.yml', async () => {
    const raw = await loadWorkflowYaml('.github/workflows/candidate.yml')
    const workflow = z
      .object({
        name: z.string(),
        on: z.object({
          workflow_dispatch: z.null(),
          workflow_call: z.object({
            outputs: z.object({
              version: z.object({
                description: z.string(),
                value: z.literal('${{ jobs.pack.outputs.version }}'),
              }),
              archive: z.object({
                description: z.string(),
                value: z.literal('${{ jobs.pack.outputs.archive }}'),
              }),
              sha256: z.object({
                description: z.string(),
                value: z.literal('${{ jobs.pack.outputs.sha256 }}'),
              }),
            }),
          }),
        }),
        permissions: z.strictObject({
          contents: z.literal('read'),
        }),
        jobs: z.object({
          pack: z.object({
            'runs-on': z.literal('ubuntu-24.04'),
            permissions: z.undefined().optional(),
            outputs: z.object({
              version: z.string().includes('steps.'),
              archive: z.string().includes('steps.'),
              sha256: z.string().includes('steps.'),
            }),
            steps: z.array(stepSchema),
          }),
          clients: z.object({
            needs: z.literal('pack'),
            permissions: z.undefined().optional(),
            strategy: z.object({
              'fail-fast': z.literal(false),
              matrix: z.object({
                os: z.array(z.string()),
                host: z.array(
                  z.object({
                    key: z.string(),
                    version: z.string(),
                    revision: z.string().regex(/^[0-9a-f]{40}$/),
                  }),
                ),
              }),
            }),
            steps: z.array(stepSchema),
          }),
          verify: z.object({
            needs: z.literal('clients'),
            permissions: z.undefined().optional(),
            steps: z.array(stepSchema),
          }),
        }),
      })
      .parse(raw)

    expect(workflow.jobs.clients.strategy.matrix.os).toEqual([
      'ubuntu-24.04',
      'macos-15',
      'windows-2025',
    ])
    expect(workflow.jobs.clients.strategy.matrix.host).toEqual([
      {
        key: 'rc',
        version: '0.2.2-rc.5',
        revision: '9c2670d3bce5275e0d1610272958121af87787bb',
      },
      {
        key: 'base',
        version: '0.2.3-alpha.4',
        revision: 'da0d9842537f4ce472691d53ad9467eaa5a0b0a8',
      },
      {
        key: 'alpha',
        version: '0.3.0-alpha.1',
        revision: '741a7ae1a55f760398cf93ae3fd9dbd97cb07e90',
      },
      {
        key: 'rc3',
        version: '0.3.0-rc.1',
        revision: 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87',
      },
    ])
    expect(workflow.jobs.clients.strategy.matrix.host.map((host) => host.version)).toEqual(
      packageManifest.engines.dsh.split(' || '),
    )
    expect(
      workflow.jobs.clients.strategy.matrix.os.length *
        workflow.jobs.clients.strategy.matrix.host.length *
        2,
    ).toBe(24)

    const compatStep = workflow.jobs.clients.steps.find(
      (step) => step.name === 'Verify source installs and host requirements',
    )
    expect(compatStep?.if).toBe("runner.os == 'Linux' && matrix.host.key == 'base'")
    expect(compatStep?.run).toContain(
      'npm install --ignore-scripts --prefix ../alpha @deepseek-ai/dsh@0.3.0-alpha.1',
    )
    expect(compatStep?.run).toContain(
      'npm install --ignore-scripts --prefix ../rc3 @deepseek-ai/dsh@0.3.0-rc.1',
    )
    expect(compatStep?.run).toContain(
      'pnpm exec tsx tests/integration/dsh-compatibility.ts ../candidate/*.tgz 0.3.0-rc.2 ../cli/node_modules ../alpha/node_modules ../rc3/node_modules > ../reports/compatibility.json',
    )

    const verifyRun = workflow.jobs.verify.steps.map((step) => step.run ?? '').join('\n')
    expect(verifyRun).toContain('node scripts/release.ts candidate/*.tgz reports --cross-platform')
  })

  it('gates OIDC provenance npm publish and official GitHub Release behind preflight, candidate.yml and release environment', async () => {
    const raw = await loadWorkflowYaml('.github/workflows/release.yml')
    const workflow = z
      .object({
        name: z.string(),
        on: z.strictObject({
          workflow_dispatch: z.object({
            inputs: z.object({
              version: z.object({
                description: z.string(),
                required: z.literal(true),
                type: z.literal('string'),
              }),
            }),
          }),
        }),
        permissions: z.strictObject({
          contents: z.literal('read'),
        }),
        jobs: z.strictObject({
          preflight: z.object({
            'runs-on': z.literal('ubuntu-24.04'),
            permissions: z.undefined().optional(),
            outputs: z.object({
              version: z.string().includes('steps.'),
            }),
            steps: z.array(stepSchema),
          }),
          candidate: z.object({
            needs: z.literal('preflight'),
            uses: z.literal('./.github/workflows/candidate.yml'),
            permissions: z.strictObject({
              contents: z.literal('read'),
            }),
          }),
          publish: z.object({
            needs: z.tuple([z.literal('preflight'), z.literal('candidate')]),
            'runs-on': z.literal('ubuntu-24.04'),
            environment: z.literal('release'),
            permissions: z.strictObject({
              'id-token': z.literal('write'),
              contents: z.literal('write'),
            }),
            steps: z.array(stepSchema),
          }),
        }),
      })
      .parse(raw)

    const preflightCheckout = workflow.jobs.preflight.steps.find((step) =>
      step.uses?.startsWith('actions/checkout@'),
    )
    expect(preflightCheckout?.with).toMatchObject({
      'fetch-depth': 0,
      'persist-credentials': false,
    })

    const preflightRun = workflow.jobs.preflight.steps.map((step) => step.run ?? '').join('\n')
    expect(preflightRun).toContain('^[0-9]+\\.[0-9]+\\.[0-9]+$')
    expect(preflightRun).toContain('package.json')
    expect(preflightRun).toContain('git rev-parse -q --verify "refs/tags/v')
    expect(preflightRun).toContain('gh release view "v')
    expect(preflightRun).toContain('npm view "dsh-swarmbeat@')

    const publishCheckout = workflow.jobs.publish.steps.find((step) =>
      step.uses?.startsWith('actions/checkout@'),
    )
    expect(publishCheckout?.with).toMatchObject({ 'persist-credentials': false })

    const publishNode = workflow.jobs.publish.steps.find((step) =>
      step.uses?.startsWith('actions/setup-node@'),
    )
    expect(publishNode?.with).toMatchObject({ 'node-version': '24.24.0' })
    expect(publishNode?.with).not.toHaveProperty('registry-url')

    const publishDownload = workflow.jobs.publish.steps.find(
      (step) => step.uses === 'actions/download-artifact@v8.0.2',
    )
    expect(publishDownload?.with).toMatchObject({ name: 'candidate', path: 'candidate' })

    const publishRun = workflow.jobs.publish.steps.map((step) => step.run ?? '').join('\n')
    expect(publishRun).toContain('npm --version')
    expect(publishRun).toContain('npm install --global npm@11')
    expect(publishRun).toContain('dsh-swarmbeat-${TARGET_VERSION}.tgz')
    expect(publishRun).toContain('sha256sum -c')

    const verifyStep = workflow.jobs.publish.steps.find(
      (step) => step.env?.['CANDIDATE_SHA256'] === '${{ needs.candidate.outputs.sha256 }}',
    )
    expect(verifyStep?.run).toContain('CANDIDATE_SHA256')

    const npmPublishStep = workflow.jobs.publish.steps.find((step) =>
      step.run?.includes('npm publish'),
    )
    expect(npmPublishStep?.run).toMatch(
      /npm publish "\.\/candidate\/\$\{[^}]+\}" --access public --provenance/,
    )
    expect(npmPublishStep?.run).not.toContain('npm publish "candidate/')

    const ghReleaseStep = workflow.jobs.publish.steps.find((step) =>
      step.run?.includes('gh release create'),
    )
    expect(ghReleaseStep?.env?.['GH_TOKEN']).toBe('${{ github.token }}')
    expect(ghReleaseStep?.run).toContain('--target "$GITHUB_SHA"')
    expect(ghReleaseStep?.run).toContain('--latest')
    expect(ghReleaseStep?.run).not.toContain('--prerelease')
    expect(ghReleaseStep?.run).toContain('.tgz.sha256')
    expect(ghReleaseStep?.run).toContain('dsh-swarmbeat@')
    expect(ghReleaseStep?.run).toContain('actions/runs/')

    const mirrorStep = workflow.jobs.publish.steps.find((step) =>
      step.run?.includes('registry.npmmirror.com/dsh-swarmbeat/sync'),
    )
    expect(mirrorStep?.run).toContain(
      'curl -fsS -X PUT "https://registry.npmmirror.com/dsh-swarmbeat/sync" || echo "::warning::',
    )
  })

  it('documents the 4-host 24-run matrix, 22 non-GUI profiles, and workflow privilege boundary in contributor guides', () => {
    const releaseSkillPath = '.agents/skills/release/SKILL.md'
    const integrationSkillPath = '.agents/skills/dsh-integration-test/SKILL.md'
    const contributingPath = 'CONTRIBUTING.md'
    const releaseSkill = readFileSync(releaseSkillPath, 'utf8')
    const integrationSkill = readFileSync(integrationSkillPath, 'utf8')
    const contributing = readFileSync(contributingPath, 'utf8')

    for (const version of packageManifest.engines.dsh.split(' || ')) {
      expect(releaseSkill).toContain(version)
      expect(integrationSkill).toContain(version)
    }

    for (const key of ['rc', 'base', 'alpha', 'rc3']) {
      expect(releaseSkill).toContain(key)
      expect(integrationSkill).toContain(key)
    }

    expect(releaseSkill).toContain('0.3.0-rc.2')
    expect(releaseSkill).not.toContain('0.3.0-alpha.2')
    expect(releaseSkill).toContain('24')
    expect(releaseSkill).toContain('22')
    expect(releaseSkill).not.toContain('18 reports')
    expect(releaseSkill).not.toContain('16 profile')
    expect(releaseSkill).not.toContain('six GUI')
    expect(releaseSkill).toContain('candidate.yml')
    expect(releaseSkill).toContain('release.yml')
    expect(releaseSkill).toContain('OIDC')

    expect(integrationSkill).toContain('dsh-v0.3.0-rc.1')
    expect(integrationSkill).toContain('0.3.0-rc.2')
    expect(integrationSkill).toContain('24')
    expect(integrationSkill).toContain('22')
    expect(integrationSkill).toContain('candidate.yml')
    expect(integrationSkill).toContain('release.yml')
    expect(integrationSkill).toContain('OIDC')

    expect(contributing).not.toContain('three pinned DSH versions')
    expect(contributing).toContain('four pinned DSH versions')
    expect(contributing).toContain('.github/workflows/candidate.yml')
    expect(contributing).toContain('.github/workflows/release.yml')

    for (const docPath of [releaseSkillPath, integrationSkillPath, contributingPath]) {
      const content = readFileSync(docPath, 'utf8')
      for (const [, target] of content.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
        if (!target || target.startsWith('https://') || target.startsWith('http://')) continue
        expect(existsSync(resolve(dirname(docPath), target)), `${docPath} -> ${target}`).toBe(true)
      }
    }
  })
})
