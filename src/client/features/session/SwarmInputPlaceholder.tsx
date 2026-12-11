import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'

export interface SwarmInputPlaceholderProps {
  readonly mode: 'workers-running' | 'coordinator-working'
  readonly t: Translate<SwarmLocaleKey>
}

export function SwarmInputPlaceholder({ mode, t }: SwarmInputPlaceholderProps) {
  return (
    <span data-testid="swarm-input-placeholder" data-mode={mode}>
      {mode === 'workers-running'
        ? t('input.placeholder.workersRunning')
        : t('input.placeholder.coordinatorWorking')}
    </span>
  )
}
