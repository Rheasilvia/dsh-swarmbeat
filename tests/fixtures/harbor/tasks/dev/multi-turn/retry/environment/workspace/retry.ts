export interface Attempt {
  status: number | null
  retryAfter?: string
  attempt: number
  headers: Record<string, string>
}

export function retry({ status, attempt, headers }: Attempt) {
  if ((status !== 429 && status !== 503) || attempt >= 5) return null
  return { delay: 300 * 2 ** attempt, headers }
}
