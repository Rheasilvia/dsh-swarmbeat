import type { Service } from '@deepseek-ai/cordis'
import type {
  SessionEvent,
  SessionHeader,
  SessionHeaderMeta,
  SessionId,
  SessionLogOffset,
  SessionSeq,
} from '@deepseek-ai/dsh-session'

export interface ReadonlySessionData {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly seq: SessionLogOffset
  readonly isEmpty: boolean
  readEvents(from?: SessionLogOffset, to?: SessionLogOffset): Promise<readonly SessionEvent[]>
  eventAt(seq: SessionSeq): SessionEvent | undefined
  snapshotEvents(from?: SessionLogOffset, to?: SessionLogOffset): readonly SessionEvent[]
}

export interface SessionData extends ReadonlySessionData {
  append(events: readonly SessionEvent[]): void
  readonlyView(): ReadonlySessionData
  close(): Promise<void>
}

export interface SessionDataCreateOptions {
  readonly seed?: readonly SessionEvent[]
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    readonly endSeq: SessionLogOffset
  }
  readonly signal?: AbortSignal
}

export declare abstract class SessionDataService extends Service {
  create(header: SessionHeader, options?: SessionDataCreateOptions): Promise<SessionData>
  create(
    id: SessionId,
    meta?: SessionHeaderMeta,
    options?: SessionDataCreateOptions,
  ): Promise<SessionData>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionData: SessionDataService
  }
}
