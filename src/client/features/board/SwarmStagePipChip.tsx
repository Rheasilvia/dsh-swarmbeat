import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CSSProperties, ReactNode, Ref } from 'react'
import { formatStageRevision, type StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './SwarmStagePipWindow.module.css'

export type PipButtonSpec = readonly [
  testId: string,
  label: string,
  children: ReactNode,
  onClick: () => void,
  dock?: boolean,
  pressed?: boolean,
]

export function renderPipButton([
  testId,
  label,
  children,
  onClick,
  dock,
  pressed,
]: PipButtonSpec): ReactNode {
  return (
    <button
      key={testId}
      type="button"
      data-testid={testId}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      className={cx(
        primitives['inlineRow'],
        primitives['focusRing'],
        dock ? css['pipDockBtn'] : css['pipBtn'],
      )}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

export interface SwarmStagePipChipProps {
  readonly chipRef: Ref<HTMLElement>
  readonly activeArtifact: StageArtifactView
  readonly artifactCount: number
  readonly compact: boolean
  readonly style?: CSSProperties | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly onRestore: () => void
  readonly onDock: () => void
  readonly onClose: () => void
}

export function SwarmStagePipChip({
  chipRef,
  activeArtifact,
  artifactCount,
  compact,
  style,
  t,
  onRestore,
  onDock,
  onClose,
}: SwarmStagePipChipProps) {
  const title = t('stage.pipTitle')
  const buttons: readonly PipButtonSpec[] = [
    ['swarm-stage-pip-expand-chip', t('stage.pipRestore'), '⤢', onRestore],
    ['swarm-stage-pip-dock', t('stage.pipDock'), t('stage.pipDock'), onDock, true],
    ['swarm-stage-pip-close', t('stage.pipClose'), '×', onClose],
  ]
  return (
    <section
      ref={chipRef}
      aria-label={title}
      data-testid="swarm-stage-pip-chip"
      data-compact={compact ? 'true' : 'false'}
      style={style}
      className={cx(tokensCss['swarmTokens'], primitives['inlineRow'], css['pipChip'])}
    >
      <span className={cx(primitives['ellipsis'], css['chipTitle'])}>
        {`${title} · ${activeArtifact.title} · ${formatStageRevision(activeArtifact.revision)}`}
      </span>
      {artifactCount > 1 ? (
        <span className={cx(primitives['pill'], primitives['tabular'], css['chipCount'])}>
          {String(artifactCount)}
        </span>
      ) : null}
      {buttons.map(renderPipButton)}
    </section>
  )
}
