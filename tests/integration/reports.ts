import { stripVTControlCharacters } from 'node:util'

export function reportError(error: unknown, paths: Readonly<Record<string, string>>): string {
  let message = stripVTControlCharacters(
    error instanceof Error ? error.message : 'Unexpected error',
  )
  for (const [key, path] of Object.entries({ ...paths, repo: process.cwd() }).sort(
    (a, b) => b[1].length - a[1].length,
  )) {
    message = message.replaceAll(path, '<' + key + '>')
  }
  return message
    .replace(/token=[^\s]+/gu, 'token=<redacted>')
    .replace(/[a-z]:[\\/]Users[\\/][^\s]+/giu, '<path>')
    .replace(/\/(?:home|Users)\/[^\s]+/gu, '<path>')
    .split('\n')
    .slice(0, 4)
    .join('\n')
}
