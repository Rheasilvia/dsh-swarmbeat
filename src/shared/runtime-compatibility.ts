export type DshRuntimeLine = '0.3' | '0.4'

export type DshRuntimeRejectionReason = 'missing' | 'malformed' | 'conflicting' | 'unsupported'

export interface ParsedDshSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (number | string)[]
  readonly build: readonly string[]
  readonly normalized: string
}

export type DshRuntimeCompatibilityResult =
  | {
      readonly compatible: true
      readonly line: DshRuntimeLine
      readonly version: string
      readonly parsed: ParsedDshSemver
    }
  | {
      readonly compatible: false
      readonly reason: DshRuntimeRejectionReason
      readonly version?: string
      readonly detail: string
    }

export interface DshRuntimeVersionSource {
  readonly source: string
  readonly version: unknown
}

const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

const DIGITS_ONLY_RE = /^\d+$/

const DSH_03_FLOOR: ParsedDshSemver = {
  major: 0,
  minor: 3,
  patch: 0,
  prerelease: ['rc', 1],
  build: [],
  normalized: '0.3.0-rc.1',
}

function parseNonNegativeInt(token: string): number | null {
  if (token.length > 1 && token.startsWith('0')) return null
  const value = Number(token)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function parseStrictSemver(raw: string): ParsedDshSemver | null {
  const match = STRICT_SEMVER_RE.exec(raw)
  if (match === null) return null
  const majorToken = match[1]
  const minorToken = match[2]
  const patchToken = match[3]
  if (majorToken === undefined || minorToken === undefined || patchToken === undefined) return null

  const major = parseNonNegativeInt(majorToken)
  const minor = parseNonNegativeInt(minorToken)
  const patch = parseNonNegativeInt(patchToken)
  if (major === null || minor === null || patch === null) return null

  const prerelease: Array<number | string> = []
  const prereleaseRaw = match[4]
  if (prereleaseRaw !== undefined) {
    for (const part of prereleaseRaw.split('.')) {
      if (part.length === 0) return null
      if (DIGITS_ONLY_RE.test(part)) {
        const numeric = parseNonNegativeInt(part)
        if (numeric === null) return null
        prerelease.push(numeric)
      } else {
        prerelease.push(part)
      }
    }
  }

  const buildRaw = match[5]
  const build = buildRaw !== undefined ? buildRaw.split('.') : []
  const core = `${String(major)}.${String(minor)}.${String(patch)}`
  const normalized = prerelease.length > 0 ? `${core}-${prerelease.map(String).join('.')}` : core

  return {
    major,
    minor,
    patch,
    prerelease,
    build,
    normalized,
  }
}

export function compareParsedSemver(left: ParsedDshSemver, right: ParsedDshSemver): -1 | 0 | 1 {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1

  const leftPre = left.prerelease
  const rightPre = right.prerelease
  if (leftPre.length === 0 && rightPre.length === 0) return 0
  if (leftPre.length === 0) return 1
  if (rightPre.length === 0) return -1

  const limit = Math.min(leftPre.length, rightPre.length)
  for (let i = 0; i < limit; i += 1) {
    const a = leftPre[i]!
    const b = rightPre[i]!
    if (a === b) continue
    if (typeof a === 'number' && typeof b === 'number') {
      return a < b ? -1 : 1
    }
    if (typeof a === 'number') return -1
    if (typeof b === 'number') return 1
    return a < b ? -1 : 1
  }
  if (leftPre.length === rightPre.length) return 0
  return leftPre.length < rightPre.length ? -1 : 1
}

export function isDsh03RuntimeVersion(parsed: ParsedDshSemver): boolean {
  return parsed.major === 0 && parsed.minor === 3 && compareParsedSemver(parsed, DSH_03_FLOOR) >= 0
}

export function isDsh04RuntimeVersion(parsed: ParsedDshSemver): boolean {
  if (parsed.major !== 0 || parsed.minor !== 4) return false
  if (parsed.prerelease.length === 0) return true
  return (
    parsed.patch === 0 &&
    parsed.prerelease.length === 2 &&
    parsed.prerelease[0] === 'rc' &&
    typeof parsed.prerelease[1] === 'number' &&
    parsed.prerelease[1] >= 1
  )
}

export function selectDshRuntimeLine(parsed: ParsedDshSemver): DshRuntimeLine | null {
  if (isDsh03RuntimeVersion(parsed)) return '0.3'
  if (isDsh04RuntimeVersion(parsed)) return '0.4'
  return null
}

export function evaluateDshRuntimeVersion(rawVersion: unknown): DshRuntimeCompatibilityResult {
  if (rawVersion === undefined || rawVersion === null) {
    return {
      compatible: false,
      reason: 'missing',
      detail: 'DSH runtime release version is missing.',
    }
  }
  if (typeof rawVersion !== 'string') {
    return {
      compatible: false,
      reason: 'malformed',
      detail: `DSH runtime release version must be a SemVer string, got ${typeof rawVersion}.`,
    }
  }
  const parsed = parseStrictSemver(rawVersion)
  if (parsed === null) {
    return {
      compatible: false,
      reason: 'malformed',
      version: rawVersion,
      detail: `DSH runtime release version ${JSON.stringify(rawVersion)} is not valid SemVer.`,
    }
  }
  const line = selectDshRuntimeLine(parsed)
  if (line === null) {
    return {
      compatible: false,
      reason: 'unsupported',
      version: parsed.normalized,
      detail: `DSH runtime release ${parsed.normalized} is outside SwarmBeat runtime compatibility policy.`,
    }
  }
  return {
    compatible: true,
    line,
    version: parsed.normalized,
    parsed,
  }
}

export function evaluateDshRuntimeSources(
  sources: readonly DshRuntimeVersionSource[],
): DshRuntimeCompatibilityResult {
  if (sources.length === 0) {
    return {
      compatible: false,
      reason: 'missing',
      detail: 'DSH runtime release version is missing from host runtime sources.',
    }
  }

  const parsedEntries: Array<{
    readonly source: string
    readonly parsed: ParsedDshSemver
  }> = []

  for (const entry of sources) {
    if (typeof entry.version !== 'string') {
      return {
        compatible: false,
        reason: 'malformed',
        detail: `DSH runtime release from ${entry.source} must be a SemVer string, got ${typeof entry.version}.`,
      }
    }
    const parsed = parseStrictSemver(entry.version)
    if (parsed === null) {
      return {
        compatible: false,
        reason: 'malformed',
        version: entry.version,
        detail: `DSH runtime release ${JSON.stringify(entry.version)} from ${entry.source} is not valid SemVer.`,
      }
    }
    parsedEntries.push({ source: entry.source, parsed })
  }

  const first = parsedEntries[0]!
  for (let i = 1; i < parsedEntries.length; i += 1) {
    const other = parsedEntries[i]!
    if (other.parsed.normalized !== first.parsed.normalized) {
      return {
        compatible: false,
        reason: 'conflicting',
        detail: `Conflicting DSH runtime releases detected: ${first.source} reports ${first.parsed.normalized} while ${other.source} reports ${other.parsed.normalized}.`,
      }
    }
  }

  return evaluateDshRuntimeVersion(first.parsed.normalized)
}
