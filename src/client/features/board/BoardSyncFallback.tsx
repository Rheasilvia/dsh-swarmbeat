import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { BoardSyncState } from '@client/state/board-sync'
import css from './SwarmBoardTab.module.css'
import type { ReadyBoardSyncState } from './useBoardController.ts'

export function renderSyncFallback(
  syncState: Exclude<BoardSyncState, ReadyBoardSyncState>,
  t: Translate<SwarmLocaleKey>,
  rootClass: string,
  onRetry?: () => void,
) {
  if (syncState.status === 'idle' || syncState.status === 'loading') {
    const isLoading = syncState.status === 'loading'
    return (
      <section
        className={rootClass}
        aria-label={t('board.title')}
        aria-busy={isLoading || undefined}
      >
        <output
          className={cx(primitives['emptyBox'], css['syncStateBox'])}
          data-testid={isLoading ? 'swarm-board-loading' : 'swarm-board-idle'}
        >
          {t(isLoading ? 'board.sync.loading' : 'board.empty')}
        </output>
      </section>
    )
  }
  return (
    <section className={rootClass} aria-label={t('board.title')}>
      <div
        className={cx(primitives['col'], css['syncErrorBox'])}
        role="alert"
        data-testid="swarm-board-error"
      >
        <strong>{t('board.sync.errorTitle')}</strong>
        <span>{syncState.error.message}</span>
        {onRetry !== undefined ? (
          <button
            type="button"
            className={cx(primitives['pill'], primitives['focusRing'], css['syncRetryButton'])}
            onClick={onRetry}
          >
            {t('board.sync.retry')}
          </button>
        ) : null}
      </div>
    </section>
  )
}
