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

export function evaluateFlag(_rules: readonly FlagRule[], _context: EvalContext): FlagDecision {
  return { enabled: false, reasonCode: 'UNIMPLEMENTED' }
}
