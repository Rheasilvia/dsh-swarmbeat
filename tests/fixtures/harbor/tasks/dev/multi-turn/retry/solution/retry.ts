export function retry({
  status,
  attempt,
  headers,
}: {
  status: number | null
  attempt: number
  headers: Record<string, string>
}) {
  if (![null, 429, 503].includes(status) || ![0, 1].includes(attempt)) return null
  return { delay: 125 * 2 ** attempt, headers: { ...headers, 'X-Route': 'OCHRE-628' } }
}
