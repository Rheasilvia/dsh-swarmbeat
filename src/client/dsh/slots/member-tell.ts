import { SWARM_TELL_COMMAND, SWARM_USER_TELL_PREFIX, type SwarmProjectionSnapshot } from '@shared'
import { parseSentTell } from '@client/features/chat/tell'
import type { SentTell, TurnTriggerNodeData } from '@client/features/chat/turn/trigger'
import { isRecord } from '@client/dsh/bridges/projection'
import {
  extractInheritedSeedCutFromEntries,
  useSessionEvents,
  type SessionsHolder,
} from '@client/dsh/bridges/usage'

const receipts = new WeakMap<
  readonly unknown[],
  { inherited: number; index: Map<number, SentTell> }
>()

function indexTells(entries: readonly unknown[], inherited: number) {
  const cached = receipts.get(entries)
  if (cached?.inherited === inherited) return cached.index
  const cut = extractInheritedSeedCutFromEntries(entries, inherited)
  const runs = new Map<string, string>()
  const index = new Map<number, SentTell>()
  for (const entry of entries) {
    if (!isRecord(entry) || entry['type'] !== 'event') continue
    const event = entry['event']
    if (!isRecord(event) || typeof event['seq'] !== 'number' || event['seq'] < cut) continue
    const data = event['data']
    if (!isRecord(data)) continue
    const id = data['commandId']
    if (typeof id !== 'string' || !id) continue
    if (event['type'] === 'command/run') {
      const source = data['source']
      if (
        data['name'] === SWARM_TELL_COMMAND &&
        isRecord(source) &&
        source['kind'] === 'user' &&
        typeof data['args'] === 'string'
      ) {
        runs.set(id, data['args'])
      }
    } else if (event['type'] === 'command/done') {
      const args = runs.get(id)
      runs.delete(id)
      if (!args || data['kind'] !== 'success' || typeof data['text'] !== 'string') continue
      const sent = parseSentTell(args, data['text'])
      if (sent) index.set(sent.seq, sent)
    }
  }
  receipts.set(entries, { inherited, index })
  return index
}

export function useMemberTells(
  sessionsHolder: SessionsHolder,
  sessionId: string,
  parentId: string | undefined,
  snapshot: SwarmProjectionSnapshot | null,
  { source, content }: TurnTriggerNodeData,
): readonly SentTell[] {
  const seqs: unknown =
    isRecord(source) && source['kind'] === 'agy-swarm/board-wake' && source['form'] === 'notice'
      ? source['seqs']
      : null
  const matches =
    parentId &&
    parentId !== sessionId &&
    snapshot?.swarmId === parentId &&
    Array.isArray(seqs) &&
    seqs.length > 0
      ? snapshot.members.filter((item) => item.dsh_session_id === sessionId)
      : []
  const member = matches.length === 1 && matches[0]?.role === 'worker' ? matches[0] : null
  const addressed =
    member &&
    content.some((block) => block.text?.includes(SWARM_USER_TELL_PREFIX + '@' + member.name + ' '))
  const index = useSessionEvents(sessionsHolder, addressed ? parentId : undefined, indexTells)
  if (!addressed || !Array.isArray(seqs)) return []
  const result: SentTell[] = []
  for (const seq of new Set<unknown>(seqs)) {
    const sent = typeof seq === 'number' ? index.get(seq) : undefined
    if (sent?.target === member.name) result.push(sent)
  }
  return result
}
