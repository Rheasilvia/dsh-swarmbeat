import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useRef } from 'react'
import type { StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageSiblingStrip.module.css'
import { StageThumbImage } from './StageThumbImage.tsx'
import { leafDirectoryLabel } from './reel-curation.ts'
import { preferredStageScrollBehavior } from './stage-browser.ts'

export interface StageSiblingStripProps {
  readonly swarmId: string
  readonly active: StageArtifactView
  readonly siblings: readonly StageArtifactView[]
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly onSelectArtifact: (artifactId: string) => void
}

export function StageSiblingStrip({
  swarmId,
  active,
  siblings,
  t,
  fetchImpl,
  onSelectArtifact,
}: StageSiblingStripProps) {
  const stripRef = useRef<HTMLDivElement | null>(null)
  const tileRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map())

  useEffect(() => {
    tileRefs.current.get(active.id)?.scrollIntoView?.({
      block: 'nearest',
      inline: 'nearest',
      behavior: preferredStageScrollBehavior(),
    })
  }, [active.id])

  if (siblings.length <= 1) return null

  const scrollStrip = (delta: number): void => {
    const el = stripRef.current
    if (el === null) return
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: delta, behavior: preferredStageScrollBehavior() })
    } else {
      el.scrollLeft += delta
    }
  }

  return (
    <section
      data-testid="swarm-stage-sibling-strip"
      aria-label={leafDirectoryLabel(active.target)}
      className={cx(primitives['col'], primitives['shrink0'], primitives['minW0'], css['wrap'])}
    >
      <div className={cx(primitives['row'], primitives['minW0'], css['header'])}>
        <span className={cx(primitives['ellipsis'], css['folder'])}>
          {leafDirectoryLabel(active.target)}
        </span>
        <span className={cx(primitives['shrink0'], primitives['tabular'], css['count'])}>
          {t('stage.siblingsCount').replaceAll('{count}', String(siblings.length))}
        </span>
      </div>
      <div className={cx(primitives['row'], primitives['minW0'], css['row'])}>
        <button
          type="button"
          data-testid="swarm-stage-siblings-prev"
          aria-label={t('stage.scrollSiblingsLeft')}
          title={t('stage.scrollSiblingsLeft')}
          className={cx(
            primitives['inlineRow'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['scrollBtn'],
          )}
          onClick={() => scrollStrip(-240)}
        >
          ‹
        </button>
        <div
          ref={stripRef}
          className={cx(primitives['row'], primitives['grow'], primitives['minW0'], css['strip'])}
        >
          {siblings.map((sibling) => {
            const selected = sibling.id === active.id
            return (
              <button
                key={sibling.id}
                ref={(el) => {
                  if (el === null) tileRefs.current.delete(sibling.id)
                  else tileRefs.current.set(sibling.id, el)
                }}
                type="button"
                data-testid="swarm-stage-sibling-item"
                data-artifact-id={sibling.id}
                data-active={selected ? 'true' : 'false'}
                aria-current={selected ? 'true' : undefined}
                title={sibling.title}
                className={cx(primitives['col'], primitives['focusRingInset'], css['tile'])}
                onClick={() => onSelectArtifact(sibling.id)}
              >
                <StageThumbImage
                  artifact={sibling}
                  swarmId={swarmId}
                  target={sibling.target}
                  size="strip"
                  t={t}
                  fetchImpl={fetchImpl}
                />
                <span className={cx(primitives['ellipsis'], css['caption'])}>{sibling.title}</span>
              </button>
            )
          })}
        </div>
        <button
          type="button"
          data-testid="swarm-stage-siblings-next"
          aria-label={t('stage.scrollSiblingsRight')}
          title={t('stage.scrollSiblingsRight')}
          className={cx(
            primitives['inlineRow'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['scrollBtn'],
          )}
          onClick={() => scrollStrip(240)}
        >
          ›
        </button>
      </div>
    </section>
  )
}
