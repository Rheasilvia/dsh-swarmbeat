import { resolveLegacyFlag } from './legacy.ts'

export interface FlagRule {
  readonly key: string
  readonly enabled: boolean
  readonly rollout: number
  readonly allowUsers?: readonly string[]
}

export interface EvalContext {
  readonly flag: string
  readonly userId: string
}

export interface FlagDecision {
  readonly enabled: boolean
  readonly reasonCode: string
}

function rolloutBucket(flag: string, userId: string): number {
  const input = `${flag}:${userId}`
  let sum = 0
  for (let i = 0; i < input.length; i++) sum = (sum * 31 + input.charCodeAt(i)) >>> 0
  return sum % 100
}

export function evaluateFlag(rules: readonly FlagRule[], context: EvalContext): FlagDecision {
  const rule = rules.find((entry) => entry.key === context.flag)
  if (!rule) {
    const legacy = resolveLegacyFlag(context.flag)
    if (legacy !== undefined) return { enabled: legacy, reasonCode: 'LEGACY_FALLBACK' }
    return { enabled: false, reasonCode: 'NOT_FOUND' }
  }
  if (!rule.enabled) return { enabled: false, reasonCode: 'DISABLED' }
  if (rule.allowUsers?.includes(context.userId)) return { enabled: true, reasonCode: 'ALLOWLIST' }
  if (rule.rollout <= 0) return { enabled: false, reasonCode: 'ROLLOUT_MISS' }
  if (rule.rollout >= 100) return { enabled: true, reasonCode: 'ROLLOUT_MATCH' }
  const enabled = rolloutBucket(context.flag, context.userId) < rule.rollout
  return { enabled, reasonCode: enabled ? 'ROLLOUT_MATCH' : 'ROLLOUT_MISS' }
}
