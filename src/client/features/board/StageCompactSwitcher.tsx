import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { formatStageRevision, type StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { StageFilterControls } from './StageFilterControls.tsx'
import filterCss from './StageFilterControls.module.css'
import { StageKindIcon } from './StageKindIcon.tsx'
import css from './StageTabBar.module.css'
import {
  groupStageArtifacts,
  INITIAL_STAGE_BROWSER_FILTER,
  type StageBrowserFilter,
} from './stage-browser.ts'
import { clampSwitcherMenuPosition, resolveRovingIndex } from './useStageTabStrip.ts'

export interface StageCompactSwitcherProps {
  readonly artifacts: readonly StageArtifactView[]
  readonly active: StageArtifactView
  readonly unreadArtifactIds: ReadonlySet<string>
  readonly menuId: string
  readonly t: Translate<SwarmLocaleKey>
  readonly onSelectArtifact: (artifactId: string) => void
}

export function StageCompactSwitcher({
  artifacts,
  active,
  unreadArtifactIds,
  menuId,
  t,
  onSelectArtifact,
}: StageCompactSwitcherProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDialogElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const prevOpenRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<StageBrowserFilter>(INITIAL_STAGE_BROWSER_FILTER)

  const grouped = useMemo(() => groupStageArtifacts(artifacts, filter), [artifacts, filter])
  const closeAndReset = (restoreFocus: boolean): void => {
    setOpen(false)
    setFilter(INITIAL_STAGE_BROWSER_FILTER)
    if (restoreFocus) triggerRef.current?.focus()
  }

  useLayoutEffect(() => {
    const wasOpen = prevOpenRef.current
    prevOpenRef.current = open
    if (!open) return
    clampSwitcherMenuPosition(menuRef.current, triggerRef.current)
    if (!wasOpen) {
      searchRef.current?.focus()
    }
  }, [grouped.matchedCount, open])

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event: PointerEvent): void => {
      if (
        wrapRef.current !== null &&
        event.target instanceof Node &&
        !wrapRef.current.contains(event.target)
      ) {
        setOpen(false)
        setFilter(INITIAL_STAGE_BROWSER_FILTER)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setFilter(INITIAL_STAGE_BROWSER_FILTER)
      triggerRef.current?.focus()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'ArrowDown') return
    const first = grouped.matchedItems[0]
    if (first === undefined) return
    event.preventDefault()
    itemRefs.current[first.id]?.focus()
  }

  const onItemKeyDown = (event: KeyboardEvent<HTMLButtonElement>, artifactId: string): void => {
    const index = grouped.matchedItems.findIndex((item) => item.id === artifactId)
    if (index < 0) return
    const next = resolveRovingIndex(event.key, index, grouped.matchedItems.length, 'vertical')
    if (next === null) return
    event.preventDefault()
    const target = grouped.matchedItems[next]
    if (target !== undefined) itemRefs.current[target.id]?.focus()
  }

  return (
    <div ref={wrapRef} className={css['switcherWrap']}>
      <button
        ref={triggerRef}
        type="button"
        data-testid="swarm-stage-switcher-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('stage.switcherLabel')}
        title={t('stage.switcherLabel')}
        className={cx(
          primitives['inlineRow'],
          primitives['tabular'],
          primitives['focusRing'],
          css['switcherTrigger'],
        )}
        onClick={() => (open ? closeAndReset(false) : setOpen(true))}
        onKeyDown={(event) => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        <span>{String(artifacts.length)}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <dialog
          ref={menuRef}
          open
          id={menuId}
          aria-label={t('stage.switcherLabel')}
          data-testid="swarm-stage-switcher-menu"
          className={css['switcherMenu']}
        >
          <StageFilterControls
            filter={filter}
            totalCount={artifacts.length}
            deliveredCount={grouped.deliveredCount}
            t={t}
            searchInputRef={searchRef}
            onSearchKeyDown={onSearchKeyDown}
            onChangeFilter={setFilter}
          />
          <div className={cx(primitives['col'], css['switcherList'])}>
            {grouped.groups.map((group) => (
              <div key={group.dirPath} className={primitives['col']}>
                <div className={cx(primitives['row'], css['groupHeader'])}>
                  <span className={primitives['ellipsis']} title={group.dirPath}>
                    {group.leafLabel}
                  </span>
                  <span className={cx(primitives['tabular'], filterCss['folderCount'])}>
                    {String(group.items.length)}
                  </span>
                </div>
                {group.items.map((artifact) => {
                  const selected = artifact.id === active.id
                  const unread = !selected && unreadArtifactIds.has(artifact.id)
                  return (
                    <button
                      key={artifact.id}
                      ref={(el) => {
                        itemRefs.current[artifact.id] = el
                      }}
                      type="button"
                      data-testid="swarm-stage-switcher-item"
                      data-artifact-id={artifact.id}
                      data-selected={selected ? 'true' : 'false'}
                      aria-current={selected ? 'true' : undefined}
                      className={cx(primitives['focusRingInset'], css['switcherItem'])}
                      onClick={() => {
                        onSelectArtifact(artifact.id)
                        closeAndReset(true)
                      }}
                      onKeyDown={(event) => onItemKeyDown(event, artifact.id)}
                    >
                      {unread ? (
                        <span className={cx(primitives['dot'], css['unreadDot'])}>
                          <span className={primitives['srOnly']}>{t('stage.unread')}</span>
                        </span>
                      ) : null}
                      <StageKindIcon
                        kind={artifact.kind}
                        target={artifact.target}
                        className={css['kindIcon']}
                      />
                      <span className={css['switcherText']}>
                        <span className={css['switcherTitle']}>{artifact.title}</span>
                        <span className={css['switcherMeta']}>
                          {`@${artifact.member} · ${artifact.target}${
                            artifact.revision > 1
                              ? ` · ${formatStageRevision(artifact.revision)}`
                              : ''
                          }`}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            ))}
            {grouped.matchedCount === 0 ? (
              <div className={filterCss['empty']}>{t('stage.browserEmpty')}</div>
            ) : null}
          </div>
        </dialog>
      ) : null}
    </div>
  )
}
