export interface Attempt {
  status: number | null
  retryAfter?: string
  attempt: number
  headers: Record<string, string>
}

export function retry({ status, attempt, headers, retryAfter }: Attempt) {
  if (![null, 429, 503].includes(status) || ![0, 1].includes(attempt)) return null
  const seconds = retryAfter?.trim() ?? ''
  const hint = status !== null && /^[0-9]+$/u.test(seconds) ? Math.min(30, Number(seconds)) : 0
  const delay = Math.max(125 * 2 ** attempt, hint * 1000)
  return { delay, headers: { ...headers, 'X-Route': 'OCHRE-628' } }
}
