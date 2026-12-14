import type { RouteEntry } from './routes.ts'

export interface MatchResult {
  readonly target: string
  readonly params: Record<string, string>
  readonly query: Record<string, string>
  readonly redirect: boolean
  readonly headers: Record<string, string>
}

export function matchRoute(routes: readonly RouteEntry[], path: string): MatchResult | null {
  for (const route of routes) {
    if (route.pattern === path) {
      return {
        target: route.target,
        params: {},
        query: {},
        redirect: Boolean(route.redirect),
        headers: {},
      }
    }
  }
  return null
}
