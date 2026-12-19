const LOOPBACK_AUTHORITY_PATTERN =
  /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?:[/?#]|$)/i

export function normalizeStageLoopbackUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  const match = LOOPBACK_AUTHORITY_PATTERN.exec(trimmed)
  if (match === null) {
    throw new Error(
      'stage_artifact url must use http://localhost:<port>, http://127.0.0.1:<port>, or http://[::1]:<port>',
    )
  }
  const portNum = Number(match[2])
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new Error('stage_artifact url port must be 1..65535')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('stage_artifact url is malformed')
  }
  if (parsed.protocol !== 'http:' || parsed.username !== '' || parsed.password !== '') {
    throw new Error('stage_artifact url must be plain http without credentials')
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') {
    throw new Error('stage_artifact url must target localhost, 127.0.0.1, or [::1]')
  }
  const origin = `http://${host}:${String(portNum)}`
  if (parsed.pathname === '/' && parsed.search === '' && parsed.hash === '') {
    return origin
  }
  return `${origin}${parsed.pathname}${parsed.search}${parsed.hash}`
}

export function isAllowedStageLoopbackUrl(rawUrl: string): boolean {
  try {
    normalizeStageLoopbackUrl(rawUrl)
    return true
  } catch {
    return false
  }
}
