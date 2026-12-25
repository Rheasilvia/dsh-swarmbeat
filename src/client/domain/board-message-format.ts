import type { DecoratedBoardMessage } from '@shared'
import type { MemberDisplayRole } from './member-display.ts'

export interface AnnotatedBoardMessage {
  readonly message: DecoratedBoardMessage
  readonly statusTag: '[done]' | '[checkpoint]' | null
  readonly displayBody: string
  readonly collapsible: boolean
  readonly accent: string
  readonly displayRole: MemberDisplayRole | null
  readonly killed: boolean
  readonly lowerAgent: string
  readonly lowerText: string
  readonly seqToken: string
}

export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}
