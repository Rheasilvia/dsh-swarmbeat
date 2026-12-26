export function jsonResponse(
  payload: unknown,
  method: string,
  status = 200,
  extraHeaders?: Readonly<Record<string, string>>,
): Response {
  return new Response(method === 'HEAD' ? null : JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  })
}
