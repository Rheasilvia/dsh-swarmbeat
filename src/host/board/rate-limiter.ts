export const DEFAULT_POST_RATE_CAPACITY = 600
export const DEFAULT_POST_RATE_PER_SECOND = 10

export type RateLimitDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly error: Error }

export interface BoardRateLimiter {
  allow(): RateLimitDecision
}

export interface RateLimiterOptions {
  readonly ratePerSecond?: number
  readonly capacity?: number
  readonly now?: () => number
}

export class RateLimiter implements BoardRateLimiter {
  readonly ratePerSecond: number
  readonly capacity: number

  private tokens: number
  private lastTimeSeconds: number | null = null
  private readonly now: () => number

  constructor(options: RateLimiterOptions = {}) {
    const ratePerSecond = options.ratePerSecond ?? DEFAULT_POST_RATE_PER_SECOND
    const capacity = options.capacity ?? DEFAULT_POST_RATE_CAPACITY
    if (!Number.isFinite(ratePerSecond) || ratePerSecond < 0) {
      throw new RangeError(`invalid ratePerSecond: ${String(ratePerSecond)}`)
    }
    if (!Number.isFinite(capacity) || capacity < 0) {
      throw new RangeError(`invalid capacity: ${String(capacity)}`)
    }
    this.ratePerSecond = ratePerSecond
    this.capacity = capacity
    this.tokens = capacity
    this.now = options.now ?? (() => Date.now() / 1000)
  }

  allow(): RateLimitDecision {
    const current = Number(this.now())
    if (this.lastTimeSeconds === null) {
      this.lastTimeSeconds = current
    }
    const elapsed = Math.max(0, current - this.lastTimeSeconds)
    this.lastTimeSeconds = current
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.ratePerSecond)
    if (this.tokens + 1e-9 < 1) {
      const perMinute = Math.round(this.ratePerSecond * 60)
      return {
        allowed: false,
        error: new Error(
          `posting too fast; slow down and retry (limit ${String(perMinute)} posts a minute)`,
        ),
      }
    }
    this.tokens = Math.max(0, this.tokens - 1)
    return { allowed: true }
  }
}

let defaultRateLimiter: RateLimiter | null = null

export function sharedRateLimiter(): RateLimiter {
  defaultRateLimiter ??= new RateLimiter()
  return defaultRateLimiter
}
