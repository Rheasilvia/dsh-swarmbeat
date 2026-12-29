import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  evaluateDshRuntimeSources,
  evaluateDshRuntimeVersion,
  isDsh03RuntimeVersion,
  isDsh04RuntimeVersion,
  parseStrictSemver,
} from '@shared'

const require = createRequire(import.meta.url)
const semver = z
  .object({
    satisfies: z.function({
      input: [z.string(), z.string(), z.object({ includePrerelease: z.boolean() }).optional()],
      output: z.boolean(),
    }),
  })
  .parse(require('semver'))

describe('DSH runtime compatibility policy', () => {
  it('selects the 0.3 provider for releases within the existing ^0.3.0-rc.1 policy including DSH-admitted prereleases', () => {
    const admitted03 = [
      '0.3.0-rc.1',
      '0.3.0-rc.2',
      '0.3.0-rc.5',
      '0.3.0-rc.10',
      '0.3.0-rc.1.preview',
      '0.3.0-rc.5+build.42',
      '0.3.0-z.1',
      '0.3.0',
      '0.3.1-alpha.0',
      '0.3.1-rc.1',
      '0.3.1',
      '0.3.99',
    ] as const

    for (const version of admitted03) {
      const result = evaluateDshRuntimeVersion(version)
      expect(result.compatible, version).toBe(true)
      if (result.compatible) {
        expect(result.line, version).toBe('0.3')
        expect(isDsh03RuntimeVersion(result.parsed), version).toBe(true)
        expect(isDsh04RuntimeVersion(result.parsed), version).toBe(false)
      }
      expect(semver.satisfies(version, '^0.3.0-rc.1', { includePrerelease: true }), version).toBe(
        true,
      )
    }
  })

  it('matches semver ^0.3.0-rc.1 with includePrerelease across edge 0.3 prereleases', () => {
    const cases = [
      '0.3.0-0',
      '0.3.0-alpha.1',
      '0.3.0-beta.9',
      '0.3.0-rc.0',
      '0.3.0-rc.1',
      '0.3.0-rc.9',
      '0.3.0-rc.10',
      '0.3.0-rc.-1',
      '0.3.0-rc.1.0',
      '0.3.0-rc',
      '0.3.0',
      '0.3.1-0',
      '0.3.1-rc.0',
      '0.3.1',
    ] as const

    for (const version of cases) {
      const parsed = parseStrictSemver(version)
      expect(parsed, version).not.toBeNull()
      const expected = semver.satisfies(version, '^0.3.0-rc.1', { includePrerelease: true })
      expect(isDsh03RuntimeVersion(parsed!), version).toBe(expected)
      expect(evaluateDshRuntimeVersion(version).compatible, version).toBe(expected)
    }
  })

  it('selects the 0.4 provider for 0.4.0-rc.N (positive integer N, two identifiers) and stable 0.4.x', () => {
    const admitted04 = [
      '0.4.0-rc.1',
      '0.4.0-rc.2',
      '0.4.0-rc.12',
      '0.4.0-rc.1+sha.a27af8b',
      '0.4.0',
      '0.4.1',
      '0.4.25',
      '0.4.2+meta.1',
    ] as const

    for (const version of admitted04) {
      const result = evaluateDshRuntimeVersion(version)
      expect(result.compatible, version).toBe(true)
      if (result.compatible) {
        expect(result.line, version).toBe('0.4')
        expect(isDsh04RuntimeVersion(result.parsed), version).toBe(true)
        expect(isDsh03RuntimeVersion(result.parsed), version).toBe(false)
      }
    }
  })

  it('rejects disallowed 0.4 prereleases, 0.2.x, 0.5+, and pre-floor 0.3 releases as unsupported', () => {
    const rejected = [
      '0.2.0',
      '0.2.2-rc.5',
      '0.2.99',
      '0.3.0-rc.0',
      '0.3.0-alpha.1',
      '0.4.0-rc.0',
      '0.4.0-rc.1.preview',
      '0.4.0-rc.1.0',
      '0.4.0-rc',
      '0.4.0-RC.1',
      '0.4.0-alpha.1',
      '0.4.0-beta.1',
      '0.4.0-rc.-1',
      '0.4.1-rc.1',
      '0.4.1-alpha.1',
      '0.5.0-rc.1',
      '0.5.0',
      '1.0.0',
    ] as const

    for (const version of rejected) {
      const result = evaluateDshRuntimeVersion(version)
      expect(result.compatible, version).toBe(false)
      if (!result.compatible) {
        expect(result.reason, version).toBe('unsupported')
      }
    }
  })

  it('classifies missing and malformed versions strictly', () => {
    for (const missing of [undefined, null]) {
      const result = evaluateDshRuntimeVersion(missing)
      expect(result.compatible).toBe(false)
      if (!result.compatible) expect(result.reason).toBe('missing')
    }

    const malformed = [
      '',
      '   ',
      'client',
      '0.4',
      '0.4.0.1',
      'v0.3.0-rc.5',
      'v0.4.0-rc.1',
      ' 0.3.0-rc.5',
      '0.3.0-rc.5 ',
      '0.4.0-rc.01',
      '00.4.0',
      '0.04.0',
      '0.4.0-',
      '0.4.0-rc.',
      '0.4.0+build.',
      123,
      {},
    ] as const

    for (const raw of malformed) {
      const label = JSON.stringify(raw)
      const result = evaluateDshRuntimeVersion(raw)
      expect(result.compatible, label).toBe(false)
      if (!result.compatible) expect(result.reason, label).toBe('malformed')
    }
  })

  it('rejects a missing runtime source list', () => {
    const empty = evaluateDshRuntimeSources([])
    expect(empty.compatible).toBe(false)
    if (!empty.compatible) expect(empty.reason).toBe('missing')
  })

  it('accepts runtime sources differing only in build metadata', () => {
    const matching = evaluateDshRuntimeSources([
      { source: 'profileContext.runtimeVersion', version: '0.4.0-rc.1+abc' },
      { source: 'pluginPackages(@deepseek-ai/dsh-app-boot)', version: '0.4.0-rc.1' },
    ])
    expect(matching.compatible).toBe(true)
    if (matching.compatible) {
      expect(matching.line).toBe('0.4')
      expect(matching.version).toBe('0.4.0-rc.1')
    }
  })

  it('rejects conflicting runtime releases after normalization', () => {
    const conflicting = evaluateDshRuntimeSources([
      { source: 'profileContext.runtimeVersion', version: '0.4.0-rc.1' },
      { source: 'pluginPackages(@deepseek-ai/dsh-app-boot)', version: '0.3.0-rc.5' },
    ])
    expect(conflicting.compatible).toBe(false)
    if (!conflicting.compatible) {
      expect(conflicting.reason).toBe('conflicting')
      expect(conflicting.detail).toContain('0.4.0-rc.1')
      expect(conflicting.detail).toContain('0.3.0-rc.5')
    }
  })

  it('rejects a malformed runtime source alongside a valid release', () => {
    const malformedAmongValid = evaluateDshRuntimeSources([
      { source: 'profileContext.runtimeVersion', version: 'bad' },
      { source: 'pluginPackages(@deepseek-ai/dsh-app-boot)', version: '0.4.0-rc.1' },
    ])
    expect(malformedAmongValid.compatible).toBe(false)
    if (!malformedAmongValid.compatible) {
      expect(malformedAmongValid.reason).toBe('malformed')
    }
  })
})
