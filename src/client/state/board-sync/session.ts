import {
  BoardMessagesResponseSchema,
  SwarmGraphSnapshotSchema,
  SwarmProjectionSnapshotSchema,
  SwarmSseFrameSchema,
  type SwarmProjectionSnapshot,
} from '@shared'
import { reduceSyncSession } from './machine.ts'
import {
  createInitialSyncSessionState,
  type SyncSessionEffect,
  type SyncSessionEvent,
  type SyncSessionState,
} from './projection.ts'
import { formatZodIssue, parseOverviewResult, parseStageResult, parseWithSchema } from './wire.ts'
import type { BoardSyncState, BoardTransport } from './types.ts'

export class SwarmSyncSession {
  readonly swarmId: string

  private readonly transport: BoardTransport
  private readonly pageLimit: number
  private readonly onSnapshot: ((snapshot: SwarmProjectionSnapshot) => void) | undefined
  private readonly listeners = new Set<() => void>()
  private state: SyncSessionState
  private abortController: AbortController | null = null
  private streamUnsub: (() => void) | null = null
  private catchUpRetryTimer: ReturnType<typeof setTimeout> | null = null
  private retryGen: number | null = null
  private paused = false

  constructor(
    swarmId: string,
    transport: BoardTransport,
    pageLimit: number,
    onSnapshot?: (snapshot: SwarmProjectionSnapshot) => void,
  ) {
    this.swarmId = swarmId
    this.transport = transport
    this.pageLimit = pageLimit
    this.onSnapshot = onSnapshot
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
    const prevSnapshot =
      this.state.publicState.status === 'ready' ? this.state.publicState.data.snapshot : null
    const { state, effects } = reduceSyncSession(this.state, event, this.pageLimit)
    this.state = state
    const nextSnapshot =
      state.publicState.status === 'ready' ? state.publicState.data.snapshot : null
    if (nextSnapshot !== null && nextSnapshot !== prevSnapshot) {
      this.onSnapshot?.(nextSnapshot)
    }
    for (const effect of effects) {
      this.runEffect(effect)
    }
  }

  stop(): void {
    this.dispatch({ type: 'stop_sync' })
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.clearCatchUpRetryTimer()
      return
    }
    const pendingGen = this.retryGen
    this.retryGen = null
    if (pendingGen !== null && this.isActiveRequest(pendingGen)) {
      this.dispatch({ type: 'catch_up_retry' })
    }
  }

  dispose(): void {
    this.dispatch({ type: 'dispose' })
    this.listeners.clear()
  }

  private clearCatchUpRetryTimer(): void {
    if (this.catchUpRetryTimer !== null) {
      clearTimeout(this.catchUpRetryTimer)
      this.catchUpRetryTimer = null
    }
  }

  private cancelCatchUpRetry(): void {
    this.clearCatchUpRetryTimer()
    this.retryGen = null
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
        this.cancelCatchUpRetry()
        this.abortController?.abort()
        this.abortController = new AbortController()
        return
      case 'cancel_catch_up_retry':
        this.cancelCatchUpRetry()
        return
      case 'schedule_catch_up_retry':
        this.clearCatchUpRetryTimer()
        this.retryGen = effect.requestGeneration
        if (this.paused) return
        this.catchUpRetryTimer = setTimeout(() => {
          this.catchUpRetryTimer = null
          this.retryGen = null
          if (!this.isActiveRequest(effect.requestGeneration)) return
          this.dispatch({ type: 'catch_up_retry' })
        }, effect.delayMs)
        return
      case 'schedule_reconnect_check':
        queueMicrotask(() => {
          if (!this.isActiveStream(effect.streamGeneration)) return
          this.dispatch({ type: 'reconnect_check' })
        })
        return
      case 'close_stream':
        this.cancelCatchUpRetry()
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
        this.cancelCatchUpRetry()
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
      getLastEventId: () =>
        this.state.publicState.status === 'ready' && this.state.contiguousSeq > 0
          ? `${this.swarmId}:${String(this.state.contiguousSeq)}`
          : undefined,
      hasReadyState: () => this.state.publicState.status === 'ready',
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
      onError: (error) => {
        if (!this.isActiveStream(streamGeneration)) return
        this.dispatch({
          type: 'stream_error',
          ...(error !== undefined ? { error } : {}),
        })
      },
    })
  }

  private async fetchFullLoad(requestGeneration: number, signal: AbortSignal): Promise<void> {
    const [snapshotRes, messagesRes] = await Promise.all([
      this.transport.fetch({ endpoint: 'snapshot', swarmId: this.swarmId }, signal),
      this.transport.fetch(
        { endpoint: 'messages', swarmId: this.swarmId, since: 0, limit: this.pageLimit },
        signal,
      ),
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

    const [viewRes, stageRes] = await Promise.all([
      this.transport.fetch({ endpoint: 'view', swarmId: this.swarmId }, signal),
      this.transport.fetch({ endpoint: 'stage', swarmId: this.swarmId }, signal),
    ])
    if (!this.isActiveRequest(requestGeneration)) return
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
