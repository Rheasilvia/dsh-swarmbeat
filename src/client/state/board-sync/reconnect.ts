export const SSE_WATCHDOG_TIMEOUT_MS = 60_000
export const HTTP_FETCH_TIMEOUT_MS = 15_000
export const RECONNECT_BASE_DELAY_MS = 500
export const RECONNECT_MAX_DELAY_MS = 15_000

const DEFAULT_API_BASE_PATH = '/api/agy-swarm'
const RELATIVE_API_BASE_PATH = 'api/agy-swarm'

export function parseRetryAfterMs(header: string | null, nowMs = Date.now()): number | null {
  if (header === null) return null
  const trimmed = header.trim()
  if (trimmed.length === 0) return null
  if (/^\d+$/u.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds * 1000 : null
  }
  const targetMs = Date.parse(trimmed)
  if (!Number.isFinite(targetMs)) return null
  return Math.max(0, targetMs - nowMs)
}

export function computeReconnectDelayMs(
  attempt: number,
  options: {
    readonly retryAfterMs?: number | null
    readonly random?: () => number
    readonly baseMs?: number
    readonly maxMs?: number
  } = {},
): number {
  const baseMs = options.baseMs ?? RECONNECT_BASE_DELAY_MS
  const maxMs = options.maxMs ?? RECONNECT_MAX_DELAY_MS
  const randomFn = options.random ?? Math.random
  const exponent = Math.max(0, attempt)
  const capped = Math.min(maxMs, baseMs * 2 ** exponent)
  const rawSample = randomFn()
  const clamped = Number.isFinite(rawSample) ? Math.min(1, Math.max(0, rawSample)) : 0.5
  const jittered = Math.round(capped * (0.5 + clamped * 0.5))
  if (
    options.retryAfterMs !== undefined &&
    options.retryAfterMs !== null &&
    Number.isFinite(options.retryAfterMs) &&
    options.retryAfterMs >= 0
  ) {
    return Math.max(jittered, Math.round(options.retryAfterMs))
  }
  return jittered
}

export function isTerminalSseStatus(status: number, hasReadyState: boolean): boolean {
  if (status === 401 || status === 403) return true
  return status === 404 && !hasReadyState
}

export function isTerminalHttpStatus(status: number): boolean {
  return status === 401 || status === 403
}

export function resolveSwarmApiBasePath(basePath?: string): string {
  if (basePath !== undefined) {
    return basePath.replace(/\/+$/u, '')
  }
  if (
    typeof document !== 'undefined' &&
    typeof document.baseURI === 'string' &&
    document.baseURI.length > 0
  ) {
    try {
      const resolved = new URL(RELATIVE_API_BASE_PATH, document.baseURI)
      if (
        resolved.protocol === 'about:' ||
        resolved.protocol === 'data:' ||
        resolved.protocol === 'blob:'
      ) {
        return DEFAULT_API_BASE_PATH
      }
      const origin =
        typeof globalThis.location?.origin === 'string' && globalThis.location.origin !== 'null'
          ? globalThis.location.origin
          : undefined
      if (origin !== undefined && resolved.origin === origin) {
        return resolved.pathname.replace(/\/+$/u, '')
      }
      return resolved.href.replace(/\/+$/u, '')
    } catch {
      return DEFAULT_API_BASE_PATH
    }
  }
  return DEFAULT_API_BASE_PATH
}
