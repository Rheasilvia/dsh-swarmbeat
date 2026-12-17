import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { deriveWorkerSurfaceSummary } from '@client/domain/swarm-surface-state'
import tokensCss from '@client/components/tokens.module.css'

export interface SwarmInputPlaceholderProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly t: Translate<SwarmLocaleKey>
}

type InputPlaceholderMode = 'none' | 'workers-running' | 'coordinator-working'

function resolveInputPlaceholderMode(
  snapshot: SwarmProjectionSnapshot | null,
): InputPlaceholderMode {
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (!summary.hasActiveLiveWorkers) return 'none'
  return summary.coordinatorWaitingForWorkers ? 'workers-running' : 'coordinator-working'
}

export function SwarmInputPlaceholder({ snapshot, t }: SwarmInputPlaceholderProps) {
  const mode = resolveInputPlaceholderMode(snapshot)
  if (mode === 'none') return null
  return (
    <span
      data-testid="swarm-input-placeholder"
      data-mode={mode}
      className={tokensCss['swarmTokens']}
    >
      {mode === 'workers-running'
        ? t('input.placeholder.workersRunning')
        : t('input.placeholder.coordinatorWorking')}
    </span>
  )
}
