import type { z } from 'zod'
import { BoardOverviewResponseSchema, StageSnapshotSchema, type StageSnapshot } from '@shared'
import type {
  BoardEndpoint,
  BoardHttpResult,
  BoardOverviewState,
  BoardSyncError,
} from '@client/state/board-sync/sync-types'

export function formatZodIssue(error: z.ZodError): string {
  const first = error.issues[0]
  if (first === undefined) return error.message
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : ''
  return `${path}${first.message}`
}

function mapFailureToSyncError(
  endpoint: BoardEndpoint,
  result: Exclude<BoardHttpResult, { readonly ok: true }>,
): BoardSyncError | null {
  if (result.kind === 'aborted') return null
  if (result.kind === 'http') {
    return { kind: 'http', endpoint, status: result.status, message: result.message }
  }
  return { kind: 'network', endpoint, message: result.message }
}

export function parseWithSchema<T>(
  endpoint: BoardEndpoint,
  schema: z.ZodType<T>,
  result: BoardHttpResult,
):
  | { readonly kind: 'ok'; readonly data: T }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'error'; readonly error: BoardSyncError } {
  if (!result.ok) {
    const mapped = mapFailureToSyncError(endpoint, result)
    return mapped === null ? { kind: 'aborted' } : { kind: 'error', error: mapped }
  }
  const parsed = schema.safeParse(result.payload)
  if (!parsed.success) {
    return {
      kind: 'error',
      error: { kind: 'schema', endpoint, message: formatZodIssue(parsed.error) },
    }
  }
  return { kind: 'ok', data: parsed.data }
}

export function parseOverviewResult(result: BoardHttpResult): BoardOverviewState | null {
  const parsed = parseWithSchema('view', BoardOverviewResponseSchema, result)
  if (parsed.kind === 'aborted') return null
  if (parsed.kind === 'error') {
    return { status: 'error', error: parsed.error.message }
  }
  if (!parsed.data.ok) {
    return { status: 'error', error: parsed.data.error }
  }
  return parsed.data.view === null
    ? { status: 'empty' }
    : { status: 'ready', view: parsed.data.view }
}

export type StageParseResult =
  | { readonly kind: 'ok'; readonly stage: StageSnapshot }
  | { readonly kind: 'missing' }
  | { readonly kind: 'error'; readonly error: BoardSyncError }

export function parseStageResult(result: BoardHttpResult): StageParseResult {
  const parsed = parseWithSchema('stage', StageSnapshotSchema, result)
  if (parsed.kind === 'ok') {
    return { kind: 'ok', stage: parsed.data }
  }
  if (parsed.kind === 'aborted') {
    return { kind: 'missing' }
  }
  if (parsed.error.kind === 'http' && parsed.error.status === 404) {
    return { kind: 'missing' }
  }
  return { kind: 'error', error: parsed.error }
}
