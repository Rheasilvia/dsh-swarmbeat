import {
  isValidMemberName,
  isWorkerTellCandidate,
  parseTellCommandInput,
  type SwarmProjectionSnapshot,
} from '@shared'
import { canOpenWorkerChat } from '@client/domain/members'

export function parseTellReceipt(text: string | undefined) {
  const match = /^Sent #([1-9]\d*) to @(\S+)\.$/u.exec(text ?? '')
  const target = match?.[2]
  const seq = Number(match?.[1])
  return target && isValidMemberName(target) && Number.isSafeInteger(seq) ? { target, seq } : null
}

export function parseSentTell(args: string | null, text: string | undefined) {
  const input = parseTellCommandInput(args ?? '')
  const receipt = parseTellReceipt(text)
  return receipt && input?.target === receipt.target ? { ...receipt, message: input.message } : null
}

export function tellRecipient(
  snapshot: SwarmProjectionSnapshot | null,
  sessionId: string,
  target: string,
) {
  if (snapshot?.swarmId !== sessionId) return null
  const member = snapshot.members.find((item) => item.name === target)
  return member && isWorkerTellCandidate(member) && canOpenWorkerChat(member) ? member : null
}
