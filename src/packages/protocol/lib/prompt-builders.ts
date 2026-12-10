import coordinatorPrompt from './prompts/coordinator.json' with { type: 'json' }
import monitorPrompt from './prompts/monitor.json' with { type: 'json' }
import narratorPrompt from './prompts/narrator.json' with { type: 'json' }
import workerPrompt from './prompts/worker.json' with { type: 'json' }
import { isMonitorName, isNarratorName } from './mentions.ts'
import type { SwarmMemberRole } from './types.ts'

export const COORDINATOR_MANUAL: string = coordinatorPrompt.content
export const WORKER_SECTION: string = workerPrompt.content
export const MONITOR_SKILL: string = monitorPrompt.content
export const NARRATOR_SKILL: string = narratorPrompt.content

export function buildWorkerSection(name: string): string {
  return WORKER_SECTION.replaceAll('%[1]s', name)
}

export function buildSystemPrompt(member: {
  readonly role: SwarmMemberRole
  readonly name: string
}): string {
  if (member.role === 'coordinator') {
    return COORDINATOR_MANUAL
  }
  const parts: string[] = [buildWorkerSection(member.name)]
  if (member.role === 'narrator' || isNarratorName(member.name)) {
    parts.push(NARRATOR_SKILL)
  } else if (member.role === 'monitor' || isMonitorName(member.name)) {
    parts.push(MONITOR_SKILL)
  }
  return parts.join('\n\n---\n\n')
}

export function buildMonitorTickPrompt(): string {
  return '[monitor] tick: check the swarm for a stall'
}
