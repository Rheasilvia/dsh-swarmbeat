import type { RouteEntry } from './routes.ts'

export interface MatchResult {
  readonly target: string
  readonly params: Record<string, string>
  readonly query: Record<string, string>
  readonly redirect: boolean
  readonly headers: Record<string, string>
}

interface Candidate {
  readonly target: string
  readonly params: Record<string, string>
  readonly query: Record<string, string>
  readonly redirect: boolean
  readonly weights: readonly number[]
}

function segments(raw: string): string[] {
  return raw.split('/').filter((part) => part.length > 0)
}

function compareWeights(left: readonly number[], right: readonly number[]): number {
  const limit = Math.max(left.length, right.length)
  for (let i = 0; i < limit; i++) {
    const a = left[i] ?? 0
    const b = right[i] ?? 0
    if (a !== b) return b - a
  }
  return 0
}

function matchPattern(route: RouteEntry, pathSegs: readonly string[]): Candidate | null {
  const patSegs = segments(route.pattern)
  const params: Record<string, string> = {}
  const weights: number[] = []
  for (let i = 0; i < patSegs.length; i++) {
    const pat = patSegs[i]
    if (pat === undefined) continue
    if (pat === '*') {
      if (i !== patSegs.length - 1) return null
      weights.push(1)
      return {
        target: route.target,
        params,
        query: route.query ? { ...route.query } : {},
        redirect: Boolean(route.redirect),
        weights,
      }
    }
    const actual = pathSegs[i]
    if (actual === undefined) return null
    if (pat.startsWith(':') && pat.length > 1) {
      params[pat.slice(1)] = actual
      weights.push(2)
    } else if (pat === actual) {
      weights.push(3)
    } else {
      return null
    }
  }
  if (patSegs.length !== pathSegs.length) return null
  return {
    target: route.target,
    params,
    query: route.query ? { ...route.query } : {},
    redirect: Boolean(route.redirect),
    weights,
  }
}

export function matchRoute(routes: readonly RouteEntry[], path: string): MatchResult | null {
  const pathSegs = segments(path)
  let best: Candidate | null = null
  for (const route of routes) {
    const candidate = matchPattern(route, pathSegs)
    if (!candidate) continue
    if (!best || compareWeights(best.weights, candidate.weights) > 0) best = candidate
  }
  if (!best) return null
  return {
    target: best.target,
    params: best.params,
    query: best.query,
    redirect: best.redirect,
    headers: best.redirect ? { 'X-Route-Cohort': 'CEDAR-419' } : {},
  }
}
