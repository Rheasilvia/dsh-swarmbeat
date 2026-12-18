import type { z } from 'zod'
import {
  BoardMessagesResponseSchema,
  BoardOverviewResponseSchema,
  StageSnapshotSchema,
  SwarmGraphSnapshotSchema,
  SwarmProjectionSnapshotSchema,
  SwarmSseFrameSchema,
  type StageSnapshot,
} from '@shared'
import { reduceSyncSession } from './machine.ts'
import {
  createInitialSyncSessionState,
  type SyncSessionEffect,
  type SyncSessionEvent,
  type SyncSessionState,
} from './model.ts'
import type {
  BoardEndpoint,
  BoardHttpResult,
  BoardOverviewState,
  BoardSyncError,
  BoardSyncState,
  BoardTransport,
} from './types.ts'

function formatZodIssue(error: z.ZodError): string {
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

function parseWithSchema<T>(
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

function parseOverviewResult(result: BoardHttpResult): BoardOverviewState | null {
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

type StageParseResult =
  | { readonly kind: 'ok'; readonly stage: StageSnapshot }
  | { readonly kind: 'missing' }
  | { readonly kind: 'error'; readonly error: BoardSyncError }

function parseStageResult(result: BoardHttpResult): StageParseResult {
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

export class SwarmSyncSession {
  readonly swarmId: string

  private readonly transport: BoardTransport
  private readonly pageLimit: number
  private readonly listeners = new Set<() => void>()
  private state: SyncSessionState
  private abortController: AbortController | null = null
  private streamUnsub: (() => void) | null = null

  constructor(swarmId: string, transport: BoardTransport, pageLimit: number) {
    this.swarmId = swarmId
    this.transport = transport
    this.pageLimit = pageLimit
    this.state = createInitialSyncSessionState(swarmId)
  }

  get publicState(): BoardSyncState {
    return this.state.publicState
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  addListener(listener: () => void): boolean {
    const wasEmpty = this.listeners.size === 0
    this.listeners.add(listener)
    return wasEmpty
  }

  removeListener(listener: () => void): boolean {
    this.listeners.delete(listener)
    return this.listeners.size === 0
  }

  dispatch(event: SyncSessionEvent): void {
    const { state, effects } = reduceSyncSession(this.state, event, this.pageLimit)
    this.state = state
    for (const effect of effects) {
      this.runEffect(effect)
    }
  }

  stop(): void {
    this.dispatch({ type: 'stop_sync' })
  }

  dispose(): void {
    this.dispatch({ type: 'dispose' })
    this.listeners.clear()
  }

  private isActiveRequest(requestGeneration: number): boolean {
    return !this.state.disposed && this.state.requestGeneration === requestGeneration
  }

  private isActiveStream(streamGeneration: number): boolean {
    return !this.state.disposed && this.state.streamGeneration === streamGeneration
  }

  private runEffect(effect: SyncSessionEffect): void {
    switch (effect.type) {
      case 'abort_http':
        this.abortController?.abort()
        this.abortController = new AbortController()
        return
      case 'close_stream':
        this.abortController?.abort()
        this.abortController = null
        this.streamUnsub?.()
        this.streamUnsub = null
        return
      case 'notify':
        for (const listener of [...this.listeners]) {
          listener()
        }
        return
      case 'open_stream':
        this.openStream(effect.streamGeneration)
        return
      case 'fetch_full_load':
        void this.fetchFullLoad(effect.requestGeneration, this.requireSignal())
        return
      case 'fetch_page':
        void this.fetchPage(effect.requestGeneration, effect.cursor, this.requireSignal())
        return
      case 'fetch_catch_up':
        void this.fetchCatchUp(
          effect.requestGeneration,
          effect.sinceCursor,
          effect.beforeSyncedHead,
          this.requireSignal(),
        )
        return
      case 'fetch_view':
        void this.fetchView(effect.requestGeneration, effect.head, this.requireSignal())
        return
      case 'fetch_graph':
        void this.fetchGraph(effect.requestGeneration, this.requireSignal())
        return
    }
  }

  private requireSignal(): AbortSignal {
    if (this.abortController === null) {
      this.abortController = new AbortController()
    }
    return this.abortController.signal
  }

  private openStream(streamGeneration: number): void {
    this.streamUnsub?.()
    this.streamUnsub = this.transport.subscribeEvents(this.swarmId, {
      onOpen: () => {
        if (!this.isActiveStream(streamGeneration)) return
        this.dispatch({ type: 'stream_open' })
      },
      onFrame: (event, rawData) => {
        if (!this.isActiveStream(streamGeneration)) return
        let parsedJson: unknown
        try {
          parsedJson = JSON.parse(rawData)
        } catch (error: unknown) {
          this.dispatch({
            type: 'stream_degraded',
            reason: error instanceof Error ? error.message : 'Invalid JSON in SSE frame',
          })
          return
        }
        const frame = SwarmSseFrameSchema.safeParse({ event, data: parsedJson })
        if (!frame.success) {
          this.dispatch({
            type: 'stream_degraded',
            reason: formatZodIssue(frame.error),
          })
          return
        }
        if (frame.data.event === 'snapshot') {
          this.dispatch({ type: 'stream_snapshot', snapshot: frame.data.data })
          return
        }
        if (frame.data.event === 'stage') {
          this.dispatch({ type: 'stream_stage', stage: frame.data.data })
          return
        }
        this.dispatch({ type: 'stream_message', message: frame.data.data })
      },
      onError: () => {
        if (!this.isActiveStream(streamGeneration)) return
        this.dispatch({ type: 'stream_error' })
      },
    })
  }

  private async fetchFullLoad(requestGeneration: number, signal: AbortSignal): Promise<void> {
    const [snapshotRes, messagesRes, viewRes, stageRes] = await Promise.all([
      this.transport.fetch({ endpoint: 'snapshot', swarmId: this.swarmId }, signal),
      this.transport.fetch(
        { endpoint: 'messages', swarmId: this.swarmId, since: 0, limit: this.pageLimit },
        signal,
      ),
      this.transport.fetch({ endpoint: 'view', swarmId: this.swarmId }, signal),
      this.transport.fetch({ endpoint: 'stage', swarmId: this.swarmId }, signal),
    ])
    if (!this.isActiveRequest(requestGeneration)) return

    const parsedSnapshot = parseWithSchema('snapshot', SwarmProjectionSnapshotSchema, snapshotRes)
    const parsedMessages = parseWithSchema('messages', BoardMessagesResponseSchema, messagesRes)
    if (parsedSnapshot.kind === 'aborted' || parsedMessages.kind === 'aborted') return
    if (parsedSnapshot.kind === 'error') {
      this.dispatch({ type: 'full_load_error', error: parsedSnapshot.error })
      return
    }
    if (parsedMessages.kind === 'error') {
      this.dispatch({ type: 'full_load_error', error: parsedMessages.error })
      return
    }
    const parsedStage = parseStageResult(stageRes)
    this.dispatch({
      type: 'full_load_ok',
      snapshot: parsedSnapshot.data,
      page: parsedMessages.data,
      overview: parseOverviewResult(viewRes) ?? { status: 'empty' },
      viewOk: viewRes.ok,
      stage: parsedStage.kind === 'ok' ? parsedStage.stage : null,
    })
    if (parsedStage.kind === 'error') {
      this.dispatch({ type: 'graph_error', error: parsedStage.error })
    }
  }

  private async fetchPage(
    requestGeneration: number,
    cursor: number,
    signal: AbortSignal,
  ): Promise<void> {
    const result = await this.transport.fetch(
      { endpoint: 'messages', swarmId: this.swarmId, since: cursor, limit: this.pageLimit },
      signal,
    )
    if (!this.isActiveRequest(requestGeneration)) return
    const parsed = parseWithSchema('messages', BoardMessagesResponseSchema, result)
    if (parsed.kind === 'aborted') return
    if (parsed.kind === 'error') {
      this.dispatch({ type: 'page_error', error: parsed.error })
      return
    }
    this.dispatch({ type: 'page_ok', cursor, page: parsed.data })
  }

  private async fetchCatchUp(
    requestGeneration: number,
    sinceCursor: number,
    beforeSyncedHead: number,
    signal: AbortSignal,
  ): Promise<void> {
    const [snapshotRes, messagesRes, stageRes] = await Promise.all([
      this.transport.fetch({ endpoint: 'snapshot', swarmId: this.swarmId }, signal),
      this.transport.fetch(
        { endpoint: 'messages', swarmId: this.swarmId, since: sinceCursor, limit: this.pageLimit },
        signal,
      ),
      this.transport.fetch({ endpoint: 'stage', swarmId: this.swarmId }, signal),
    ])
    if (!this.isActiveRequest(requestGeneration)) return
    const parsedSnapshot = parseWithSchema('snapshot', SwarmProjectionSnapshotSchema, snapshotRes)
    const parsedMessages = parseWithSchema('messages', BoardMessagesResponseSchema, messagesRes)
    if (parsedSnapshot.kind === 'aborted' || parsedMessages.kind === 'aborted') return
    if (parsedSnapshot.kind === 'error') {
      this.dispatch({ type: 'catch_up_error', error: parsedSnapshot.error })
      return
    }
    if (parsedMessages.kind === 'error') {
      this.dispatch({ type: 'catch_up_error', error: parsedMessages.error })
      return
    }
    const parsedStage = parseStageResult(stageRes)
    this.dispatch({
      type: 'catch_up_ok',
      snapshot: parsedSnapshot.data,
      page: parsedMessages.data,
      stage: parsedStage.kind === 'ok' ? parsedStage.stage : null,
      sinceCursor,
      beforeSyncedHead,
    })
    if (parsedStage.kind === 'error') {
      this.dispatch({ type: 'graph_error', error: parsedStage.error })
    }
  }

  private async fetchView(
    requestGeneration: number,
    head: number,
    signal: AbortSignal,
  ): Promise<void> {
    const result = await this.transport.fetch({ endpoint: 'view', swarmId: this.swarmId }, signal)
    if (!this.isActiveRequest(requestGeneration)) return
    this.dispatch({
      type: 'view_done',
      head,
      overview: parseOverviewResult(result),
    })
  }

  private async fetchGraph(requestGeneration: number, signal: AbortSignal): Promise<void> {
    const result = await this.transport.fetch({ endpoint: 'graph', swarmId: this.swarmId }, signal)
    if (!this.isActiveRequest(requestGeneration)) return
    const parsed = parseWithSchema('graph', SwarmGraphSnapshotSchema, result)
    if (parsed.kind === 'aborted') return
    if (parsed.kind === 'error') {
      this.dispatch({ type: 'graph_error', error: parsed.error })
      return
    }
    this.dispatch({ type: 'graph_ok', graph: parsed.data })
  }
}
