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

export function checkLimits(_requests: readonly LimitRequest[]): LimitDecision[] {
  return []
}
