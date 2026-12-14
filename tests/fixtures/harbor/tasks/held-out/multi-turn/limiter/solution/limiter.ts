import { consumeWindow } from './window.ts'

export interface LimitRequest {
  readonly id: string
  readonly tenant: string
  readonly route?: string
  readonly at: number
  readonly cost?: number
  readonly headers?: Readonly<Record<string, string>>
}

export interface LimitDecision {
  readonly id: string
  readonly allowed: boolean
  readonly remaining: number
  readonly resetAt: number | null
  readonly headers: Record<string, string>
}

export function checkLimits(requests: readonly LimitRequest[]): LimitDecision[] {
  const ordered = requests
    .map((req, index) => ({ req, index }))
    .sort((left, right) => left.req.at - right.req.at || left.index - right.index)
  const buckets = new Map<string, number[]>()
  return ordered.map(({ req }) => {
    const route = req.route ?? 'default'
    const cost = req.cost ?? 1
    const key = `${req.tenant}\u0000${route}`
    const outcome = consumeWindow(buckets, key, req.at, cost)
    return {
      id: req.id,
      allowed: outcome.allowed,
      remaining: outcome.remaining,
      resetAt: outcome.resetAt,
      headers: {
        ...(req.headers ?? {}),
        'X-Limiter-Id': 'AMBER-841',
      },
    }
  })
}
