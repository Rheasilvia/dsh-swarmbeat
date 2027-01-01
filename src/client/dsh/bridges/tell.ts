import { parseTellReceipt, tellRecipient } from '@client/features/chat/tell'
import type { SwarmLiveStore } from './live.ts'
import type { SwarmNavigation } from './navigation.ts'
import {
  isNonRootSessionSummary,
  isRecord,
  readSwarmProjection,
  sessionProjections,
} from './projection.ts'
import type { SessionsHolder } from './usage.ts'

function isCurrentRoot(list: unknown, sessionId: string): boolean {
  if (!isRecord(list) || !isRecord(list['byId']) || isNonRootSessionSummary(list, sessionId))
    return false
  const row = list['byId'][sessionId]
  if (!isRecord(row) || row['blank'] === true || !isRecord(row['retainedBy'])) return false
  const count = row['retainedBy']['mainView']
  return typeof count === 'number' && count > 0
}

export function createTellNavigation(
  sessions: SessionsHolder,
  live: SwarmLiveStore,
  openWorkerChat: SwarmNavigation['openWorkerChat'],
) {
  const last = new Map<string, number>()
  return (sessionId: string, text: string) => {
    const receipt = parseTellReceipt(text)
    if (!receipt || receipt.seq <= (last.get(sessionId) ?? 0)) return
    last.set(sessionId, receipt.seq)
    const list = sessions.get()?.list.getSnapshot()
    if (!isCurrentRoot(list, sessionId)) return
    const snapshot = live.getSnapshot(
      sessionId,
      readSwarmProjection(sessionProjections(list), sessionId),
    )
    if (snapshot?.finished) return
    const member = tellRecipient(snapshot, sessionId, receipt.target)
    if (member) openWorkerChat(member, sessionId)
  }
}
