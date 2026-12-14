export interface RouteEntry {
  readonly pattern: string
  readonly target: string
  readonly redirect?: boolean
  readonly query?: Readonly<Record<string, string>>
}

export const DEFAULT_ROUTES: readonly RouteEntry[] = [
  { pattern: '/users/:id', target: '/v2/users', query: { view: 'summary' } },
  { pattern: '/users/me', target: '/v2/profile', redirect: true, query: { source: 'alias' } },
  { pattern: '/users/*', target: '/v2/legacy', redirect: true },
]
