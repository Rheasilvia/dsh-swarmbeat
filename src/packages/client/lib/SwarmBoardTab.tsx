import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { SwarmMemberView } from '../../protocol/index.ts'
import type { BoardSyncState, BoardTabRequest, SwarmBoardViewTab } from './board-sync-types.ts'
import { colorForBoardAgent, extractLeadingBoardStatusTag } from './board-wake-parser.ts'
import { deriveOverviewFromBoard } from './derived-overview.ts'
import type { SwarmLocaleKey } from './locales.ts'
import { isLongBoardMessage, renderBoardMarkdown } from './markdown.tsx'
import { SwarmGraphPanel } from './SwarmGraphPanel.tsx'
import css from './SwarmBoardTab.module.css'

export type { SwarmBoardViewTab }

export interface SwarmBoardTabProps {
  readonly syncState: BoardSyncState
  readonly initialTab?: SwarmBoardViewTab
  readonly t: Translate<SwarmLocaleKey>
  readonly onRetry?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

const TAB_ORDER: readonly SwarmBoardViewTab[] = ['board', 'members', 'graph', 'overview']

function formatTime(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

type BoardQuickFilter =
  '__all__' | '__milestones__' | '__checkpoint__' | '__done__' | `agent:${string}`

export function SwarmBoardTab({
  syncState,
  initialTab = 'board',
  t,
  onRetry,
  onOpenWorkerChat,
}: SwarmBoardTabProps) {
  if (syncState.status === 'idle') {
    return (
      <section className={css['root']} aria-label={t('board.title')}>
        <output className={css['syncStateBox']} data-testid="swarm-board-idle">
          {t('board.empty')}
        </output>
      </section>
    )
  }

  if (syncState.status === 'loading') {
    return (
      <section className={css['root']} aria-label={t('board.title')} aria-busy="true">
        <output className={css['syncStateBox']} data-testid="swarm-board-loading">
          {t('board.sync.loading')}
        </output>
      </section>
    )
  }

  if (syncState.status === 'error') {
    return (
      <section className={css['root']} aria-label={t('board.title')}>
        <div className={css['syncErrorBox']} role="alert" data-testid="swarm-board-error">
          <strong>{t('board.sync.errorTitle')}</strong>
          <span>{syncState.error.message}</span>
          {onRetry !== undefined ? (
            <button type="button" className={css['syncRetryButton']} onClick={onRetry}>
              {t('board.sync.retry')}
            </button>
          ) : null}
        </div>
      </section>
    )
  }

  return (
    <SwarmBoardReadyView
      syncState={syncState}
      initialTab={initialTab}
      t={t}
      {...(onRetry !== undefined ? { onRetry } : {})}
      {...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {})}
    />
  )
}

interface SwarmBoardReadyViewProps {
  readonly syncState: Extract<BoardSyncState, { readonly status: 'ready' }>
  readonly initialTab: SwarmBoardViewTab
  readonly t: Translate<SwarmLocaleKey>
  readonly onRetry?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

function SwarmBoardReadyView({
  syncState,
  initialTab,
  t,
  onRetry,
  onOpenWorkerChat,
}: SwarmBoardReadyViewProps) {
  const { snapshot, messages, graph, overview } = syncState.data
  const tabRequest: BoardTabRequest | undefined = syncState.tabRequest
  const baseId = useId()
  const requestKey =
    tabRequest !== undefined
      ? `req:${syncState.swarmId}:${tabRequest.tab}:${String(tabRequest.nonce)}`
      : `init:${syncState.swarmId}:${initialTab}`
  const resolvedInitialTab = tabRequest?.tab ?? initialTab
  const [tabSelection, setTabSelection] = useState<{
    readonly base: string
    readonly tab: SwarmBoardViewTab
  }>(() => ({ base: requestKey, tab: resolvedInitialTab }))
  const activeTab = tabSelection.base === requestKey ? tabSelection.tab : resolvedInitialTab
  const setActiveTab = (tab: SwarmBoardViewTab): void => {
    setTabSelection({ base: requestKey, tab })
  }
  const [searchQuery, setSearchQuery] = useState('')
  const [channelFilter, setChannelFilter] = useState('__all__')
  const [quickFilter, setQuickFilter] = useState<BoardQuickFilter>('__all__')
  const [expandedSeqs, setExpandedSeqs] = useState<ReadonlySet<number>>(() => new Set())
  const [follow, setFollow] = useState(true)
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null)

  const tabRefs = useRef<Partial<Record<SwarmBoardViewTab, HTMLButtonElement | null>>>({})
  const feedRef = useRef<HTMLDivElement | null>(null)

  const knownSeqs = useMemo(() => new Set(messages.map((msg) => msg.seq)), [messages])

  const channels = useMemo(() => {
    const names = new Set<string>(['main'])
    if (snapshot !== null) {
      for (const ch of snapshot.channels) {
        names.add(ch.name)
      }
    }
    for (const msg of messages) {
      if (msg.channel.length > 0) names.add(msg.channel)
    }
    return [...names]
  }, [messages, snapshot])

  const authors = useMemo(() => {
    const names = new Set<string>()
    for (const msg of messages) {
      names.add(msg.agent)
    }
    return [...names]
  }, [messages])

  const filteredMessages = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase()
    return messages.filter((msg) => {
      if (channelFilter !== '__all__' && msg.channel !== channelFilter) return false
      const statusTag = extractLeadingBoardStatusTag(msg.text).statusTag
      if (quickFilter === '__milestones__' && msg.agent !== 'system' && statusTag === null) {
        return false
      }
      if (quickFilter === '__checkpoint__' && statusTag !== '[checkpoint]') return false
      if (quickFilter === '__done__' && statusTag !== '[done]') return false
      if (quickFilter.startsWith('agent:') && msg.agent !== quickFilter.slice('agent:'.length)) {
        return false
      }
      if (needle.length === 0) return true
      return (
        msg.text.toLowerCase().includes(needle) ||
        msg.agent.toLowerCase().includes(needle) ||
        `#${String(msg.seq)}`.includes(needle)
      )
    })
  }, [channelFilter, messages, quickFilter, searchQuery])

  useEffect(() => {
    const feed = feedRef.current
    if (activeTab !== 'board' || feed === null) return
    if (highlightedSeq !== null) {
      const target = feed.querySelector<HTMLElement>(`[data-seq="${String(highlightedSeq)}"]`)
      if (target !== null) {
        const feedRect = feed.getBoundingClientRect()
        const targetRect = target.getBoundingClientRect()
        const nextTop =
          feed.scrollTop +
          (targetRect.top - feedRect.top) -
          (feed.clientHeight - targetRect.height) / 2
        feed.scrollTop = Math.max(0, nextTop)
      }
      return
    }
    if (follow && filteredMessages.length > 0) {
      feed.scrollTop = feed.scrollHeight
    }
  }, [activeTab, filteredMessages, follow, highlightedSeq])

  function handleJumpSeq(seq: number): void {
    setChannelFilter('__all__')
    setQuickFilter('__all__')
    setSearchQuery('')
    setFollow(false)
    setHighlightedSeq(seq)
    setActiveTab('board')
  }

  function handleFilterAgent(agent: string): void {
    setChannelFilter('__all__')
    setSearchQuery('')
    setHighlightedSeq(null)
    setQuickFilter(`agent:${agent}`)
    setActiveTab('board')
  }

  function toggleExpandedSeq(seq: number): void {
    setExpandedSeqs((prev) => {
      const next = new Set(prev)
      if (next.has(seq)) next.delete(seq)
      else next.add(seq)
      return next
    })
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number): void {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % TAB_ORDER.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + TAB_ORDER.length) % TAB_ORDER.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = TAB_ORDER.length - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    const targetTab = TAB_ORDER[nextIndex]
    if (targetTab === undefined) return
    setActiveTab(targetTab)
    tabRefs.current[targetTab]?.focus()
  }

  const headSeq = snapshot.head
  const statusLabel = snapshot.finished
    ? t('board.status.finished')
    : snapshot.counts.working > 0
      ? t('board.status.running')
      : t('board.status.waiting')

  const memberTabCount = snapshot.members.length
  const titleText = snapshot.title || t('board.title')

  const showSyncBanner =
    syncState.stream.status === 'reconnecting' ||
    syncState.stream.degraded ||
    syncState.refreshError !== undefined
  const syncBannerText =
    syncState.stream.status === 'reconnecting'
      ? t('board.sync.reconnecting')
      : syncState.refreshError !== undefined
        ? syncState.refreshError.message
        : t('board.sync.degraded')

  return (
    <section className={css['root']} aria-label={t('board.title')}>
      <header className={css['header']}>
        <div className={css['titleBlock']}>
          <h2 className={css['title']} title={titleText}>
            {titleText}
          </h2>
        </div>
        <div className={css['headerMeta']}>
          <output
            className={css['statusBadge']}
            data-finished={snapshot.finished ? 'true' : 'false'}
          >
            <span className={css['statusDot']} aria-hidden="true" />
            <span>{statusLabel}</span>
          </output>
          <span className={css['headPill']}>{`#${String(headSeq)}`}</span>
        </div>
      </header>

      {showSyncBanner ? (
        <output
          className={css['syncBanner']}
          data-testid="swarm-board-sync-banner"
          data-stream={syncState.stream.status}
          data-degraded={syncState.stream.degraded ? 'true' : 'false'}
        >
          <span>{syncBannerText}</span>
          {onRetry !== undefined ? (
            <button type="button" className={css['syncBannerButton']} onClick={onRetry}>
              {t('board.sync.retry')}
            </button>
          ) : null}
        </output>
      ) : null}

      <div className={css['tablist']} role="tablist" aria-label={t('board.title')}>
        {TAB_ORDER.map((tabId, index) => {
          const selected = activeTab === tabId
          const label = t(`board.tabs.${tabId}`)
          const count =
            tabId === 'board' ? messages.length : tabId === 'members' ? memberTabCount : null
          return (
            <button
              key={tabId}
              ref={(el) => {
                tabRefs.current[tabId] = el
              }}
              id={`${baseId}-tab-${tabId}`}
              type="button"
              role="tab"
              aria-label={label}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${tabId}`}
              tabIndex={selected ? 0 : -1}
              className={css['tabButton']}
              onClick={() => setActiveTab(tabId)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              <span>{label}</span>
              {count !== null ? <span className={css['tabCount']}>{String(count)}</span> : null}
            </button>
          )
        })}
      </div>

      <div
        id={`${baseId}-panel-board`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-board`}
        hidden={activeTab !== 'board'}
        className={css['panel']}
      >
        {activeTab === 'board' ? (
          <>
            <div className={css['boardControls']}>
              <div className={css['toolbar']}>
                {channels.length > 1 ? (
                  <select
                    aria-label={t('board.channelLabel')}
                    className={css['channelSelect']}
                    value={channelFilter}
                    onChange={(event) => setChannelFilter(event.target.value)}
                  >
                    <option value="__all__">{t('board.allChannels')}</option>
                    {channels.map((ch) => (
                      <option key={ch} value={ch}>
                        {`#${ch}`}
                      </option>
                    ))}
                  </select>
                ) : null}

                <input
                  type="search"
                  aria-label={t('board.searchLabel')}
                  placeholder={t('board.searchPlaceholder')}
                  className={css['searchInput']}
                  value={searchQuery}
                  onChange={(event) => {
                    setHighlightedSeq(null)
                    setSearchQuery(event.target.value)
                  }}
                />

                <button
                  type="button"
                  aria-pressed={follow}
                  className={css['followButton']}
                  onClick={() => setFollow((prev) => !prev)}
                >
                  <span className={css['followDot']} aria-hidden="true" />
                  <span>{follow ? t('board.followOn') : t('board.followOff')}</span>
                </button>
              </div>

              {messages.length > 0 ? (
                <div className={css['filterStrip']}>
                  <button
                    type="button"
                    className={css['filterChip']}
                    aria-pressed={quickFilter === '__all__'}
                    onClick={() => setQuickFilter('__all__')}
                  >
                    {t('board.filterAll')}
                  </button>
                  <button
                    type="button"
                    className={css['filterChip']}
                    aria-pressed={quickFilter === '__milestones__'}
                    onClick={() =>
                      setQuickFilter((prev) =>
                        prev === '__milestones__' ? '__all__' : '__milestones__',
                      )
                    }
                  >
                    {t('board.filterMilestones')}
                  </button>
                  <button
                    type="button"
                    className={css['filterChip']}
                    aria-pressed={quickFilter === '__checkpoint__'}
                    onClick={() =>
                      setQuickFilter((prev) =>
                        prev === '__checkpoint__' ? '__all__' : '__checkpoint__',
                      )
                    }
                  >
                    {t('board.filterCheckpoint')}
                  </button>
                  <button
                    type="button"
                    className={css['filterChip']}
                    aria-pressed={quickFilter === '__done__'}
                    onClick={() =>
                      setQuickFilter((prev) => (prev === '__done__' ? '__all__' : '__done__'))
                    }
                  >
                    {t('board.filterDone')}
                  </button>
                  {authors.map((author) => {
                    const token: BoardQuickFilter = `agent:${author}`
                    return (
                      <button
                        key={author}
                        type="button"
                        className={css['filterChip']}
                        aria-pressed={quickFilter === token}
                        onClick={() =>
                          setQuickFilter((prev) => (prev === token ? '__all__' : token))
                        }
                      >
                        {`@${author}`}
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>

            {filteredMessages.length === 0 ? (
              <div className={css['panelScroll']}>
                <div className={css['emptyBox']}>{t('board.empty')}</div>
              </div>
            ) : (
              <div ref={feedRef} className={css['feed']}>
                {filteredMessages.map((msg) => {
                  const isHighlighted = highlightedSeq === msg.seq
                  const accent = colorForBoardAgent(msg.agent)
                  const collapsible = isLongBoardMessage(msg.text)
                  const expanded = !collapsible || expandedSeqs.has(msg.seq)
                  const extracted = extractLeadingBoardStatusTag(msg.text)
                  const displayBody = extracted.body.length > 0 ? extracted.body : msg.text
                  return (
                    <article
                      key={msg.seq}
                      data-seq={msg.seq}
                      data-testid="swarm-board-post"
                      data-highlighted={isHighlighted ? 'true' : undefined}
                      className={css['postCard']}
                    >
                      <div className={css['postMeta']}>
                        <span
                          className={css['agentDot']}
                          style={{ backgroundColor: accent }}
                          aria-hidden="true"
                        />
                        <span className={css['postAuthor']}>{`@${msg.agent}`}</span>
                        <span className={css['postSeq']}>{`#${String(msg.seq)}`}</span>
                        {msg.channel !== 'main' ? (
                          <span className={css['postChannel']}>{`#${msg.channel}`}</span>
                        ) : null}
                        {extracted.statusTag !== null ? (
                          <span
                            className={
                              extracted.statusTag === '[done]'
                                ? css['doneToken']
                                : css['checkpointToken']
                            }
                          >
                            {extracted.statusTag}
                          </span>
                        ) : null}
                        <span className={css['postTime']}>{formatTime(msg.time)}</span>
                      </div>
                      <div
                        className={css['postBody']}
                        data-clamped={collapsible && !expanded ? 'true' : 'false'}
                      >
                        {renderBoardMarkdown(displayBody, {
                          knownSeqs,
                          jumpPrefix: t('board.jumpTo'),
                          onJumpSeq: handleJumpSeq,
                          styles: css,
                        })}
                      </div>
                      {collapsible ? (
                        <button
                          type="button"
                          className={css['expandToggle']}
                          aria-expanded={expanded}
                          onClick={() => toggleExpandedSeq(msg.seq)}
                        >
                          {expanded ? t('board.showLess') : t('board.showMore')}
                        </button>
                      ) : null}
                    </article>
                  )
                })}
              </div>
            )}
          </>
        ) : null}
      </div>

      <div
        id={`${baseId}-panel-members`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-members`}
        hidden={activeTab !== 'members'}
        className={css['panel']}
      >
        {activeTab === 'members' ? (
          <div className={css['panelScroll']}>
            {snapshot === null || snapshot.members.length === 0 ? (
              <div className={css['emptyBox']}>{t('members.empty')}</div>
            ) : (
              <div className={css['membersStack']}>
                {(
                  [
                    {
                      key: 'active',
                      label: t('members.activeGroup'),
                      items: snapshot.members.filter((member) => !member.killed),
                    },
                    {
                      key: 'terminated',
                      label: t('members.terminatedGroup'),
                      items: snapshot.members.filter((member) => member.killed),
                    },
                  ] as const
                ).map((group) =>
                  group.items.length === 0 ? null : (
                    <section
                      key={group.key}
                      className={css['membersGroup']}
                      aria-label={group.label}
                    >
                      <h4 className={css['sectionHeading']}>{group.label}</h4>
                      <div className={css['membersList']}>
                        {group.items.map((member) => {
                          const canOpenChat =
                            onOpenWorkerChat !== undefined &&
                            member.role !== 'coordinator' &&
                            typeof member.dsh_session_id === 'string' &&
                            member.dsh_session_id.length > 0
                          const badgeState = member.finished ? 'done' : member.state
                          const latestMemberPost = [...messages]
                            .reverse()
                            .find((msg) => msg.agent.toLowerCase() === member.name.toLowerCase())
                          return (
                            <div
                              key={member.name}
                              className={css['memberRow']}
                              data-killed={member.killed ? 'true' : undefined}
                            >
                              <div className={css['memberPrimary']}>
                                {canOpenChat ? (
                                  <button
                                    type="button"
                                    className={css['memberLink']}
                                    onClick={() => onOpenWorkerChat(member)}
                                  >
                                    {`@${member.name}`}
                                  </button>
                                ) : (
                                  <span className={css['memberStaticName']}>
                                    {`@${member.name}`}
                                  </span>
                                )}
                                <span className={css['rolePill']}>{member.role}</span>
                                <span className={css['statePill']} data-state={badgeState}>
                                  {t(`state.${badgeState}`)}
                                </span>
                                {member.fork_of !== null ? (
                                  <span className={css['metaTag']}>
                                    {`${t('members.forkOf')} @${member.fork_of}`}
                                  </span>
                                ) : null}
                              </div>
                              <div className={css['memberFacts']}>
                                <span>{`${t('members.model')}: ${member.model || '—'}`}</span>
                                <span>{`${t('members.workspace')}: ${member.workspace?.kind ?? 'inherit'}`}</span>
                                <span>{`${t('members.read')}: #${String(member.read)}`}</span>
                                <span>{`${t('members.lastPost')}: ${member.last_post || '—'}`}</span>
                              </div>
                              {latestMemberPost !== undefined ? (
                                <p className={css['memberPreview']}>
                                  {`#${String(latestMemberPost.seq)} ${latestMemberPost.text.replace(/\s+/gu, ' ').trim()}`}
                                </p>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  ),
                )}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <div
        id={`${baseId}-panel-graph`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-graph`}
        hidden={activeTab !== 'graph'}
        className={css['panel']}
      >
        {activeTab === 'graph' ? (
          <div className={css['panelScroll']}>
            <SwarmGraphPanel
              snapshot={snapshot}
              messages={messages}
              graph={graph}
              t={t}
              onJumpToBoardSeq={handleJumpSeq}
              onFilterBoardAgent={handleFilterAgent}
            />
          </div>
        ) : null}
      </div>

      <div
        id={`${baseId}-panel-overview`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-overview`}
        hidden={activeTab !== 'overview'}
        className={css['panel']}
      >
        {activeTab === 'overview' ? (
          <div className={css['panelScroll']}>
            {overview.status === 'error' ? (
              <div className={css['errorBox']} data-testid="swarm-overview-error" role="alert">
                <strong>{t('overview.error')}</strong>
                {overview.error.length > 0 ? <span>{`: ${overview.error}`}</span> : null}
              </div>
            ) : overview.status === 'empty' &&
              snapshot.members.length === 0 &&
              messages.length === 0 ? (
              <div className={css['emptyBox']} data-testid="swarm-overview-empty">
                {t('overview.empty')}
              </div>
            ) : (
              (() => {
                const isDerived = overview.status === 'empty'
                const effectiveOverview = isDerived
                  ? deriveOverviewFromBoard(
                      snapshot,
                      messages,
                      snapshot.finished
                        ? t('overview.derivedHeadlineDone')
                        : t('overview.derivedHeadlineActive'),
                    )
                  : overview.view
                return (
                  <div className={css['overviewStack']}>
                    {isDerived ? (
                      <output className={css['derivedBanner']} data-testid="swarm-overview-derived">
                        {t('overview.derivedBadge')}
                      </output>
                    ) : effectiveOverview.as_of_seq < headSeq ? (
                      <output className={css['staleBanner']} data-testid="swarm-overview-stale">
                        {`${t('overview.stale')} (#${String(effectiveOverview.as_of_seq)} < #${String(headSeq)})`}
                      </output>
                    ) : null}

                    <article className={css['overviewCard']}>
                      <div className={css['overviewHeader']}>
                        <h3 className={css['overviewGoal']}>{effectiveOverview.goal.title}</h3>
                        <span className={css['phasePill']}>
                          {`${t('overview.phase')}: ${effectiveOverview.phase.label} (${String(effectiveOverview.phase.index)}/${String(effectiveOverview.phase.total)})`}
                        </span>
                      </div>
                      <p className={css['overviewHeadline']}>{effectiveOverview.headline}</p>
                      <p className={css['overviewSummary']}>{effectiveOverview.running_summary}</p>
                      <div className={css['overviewAsOf']}>
                        {`${t('overview.asOf')} #${String(effectiveOverview.as_of_seq)}`}
                      </div>
                    </article>

                    {effectiveOverview.workstreams.length > 0 ? (
                      <section
                        className={css['overviewSection']}
                        aria-label={t('overview.workstreams')}
                      >
                        <h4 className={css['sectionHeading']}>{t('overview.workstreams')}</h4>
                        <div className={css['overviewGrid']}>
                          {effectiveOverview.workstreams.map((ws) => {
                            const normalizedTitle = ws.short.title.replace(/^@/u, '').toLowerCase()
                            const matchedMember =
                              snapshot?.members.find(
                                (m) =>
                                  m.name.toLowerCase() === normalizedTitle ||
                                  `ws-${m.name.replace(/[^a-z0-9-]/gu, '-')}` === ws.id,
                              ) ?? null
                            const dotName = matchedMember?.name ?? (normalizedTitle || ws.id)
                            const firstRefSeq = ws.refs
                              .map((ref) => /^#(\d+)$/u.exec(ref)?.[1])
                              .find((val): val is string => val !== undefined)
                            const seqNum = firstRefSeq !== undefined ? Number(firstRefSeq) : null
                            const validSeq =
                              seqNum !== null && knownSeqs.has(seqNum) ? seqNum : null
                            const canOpenChat =
                              onOpenWorkerChat !== undefined &&
                              matchedMember !== null &&
                              typeof matchedMember.dsh_session_id === 'string' &&
                              matchedMember.dsh_session_id.length > 0
                            return (
                              <article key={ws.id} className={css['subCard']}>
                                <div className={css['subCardHead']}>
                                  <span className={css['subCardIdentity']}>
                                    <span
                                      className={css['agentDot']}
                                      style={{ backgroundColor: colorForBoardAgent(dotName) }}
                                      aria-hidden="true"
                                    />
                                    <strong className={css['subCardTitle']}>
                                      {ws.short.title}
                                    </strong>
                                  </span>
                                  <span className={css['statePill']} data-state={ws.state}>
                                    {ws.state}
                                  </span>
                                </div>
                                <p className={css['subCardBody']}>{ws.short.line}</p>
                                {validSeq !== null || canOpenChat ? (
                                  <div className={css['subCardActions']}>
                                    {validSeq !== null ? (
                                      <button
                                        type="button"
                                        className={css['subCardActionBtn']}
                                        onClick={() => handleJumpSeq(validSeq)}
                                      >
                                        {`#${String(validSeq)}`}
                                      </button>
                                    ) : null}
                                    {canOpenChat ? (
                                      <button
                                        type="button"
                                        className={css['subCardActionBtn']}
                                        onClick={() => onOpenWorkerChat(matchedMember)}
                                      >
                                        {t('overview.openChat')}
                                      </button>
                                    ) : null}
                                  </div>
                                ) : null}
                              </article>
                            )
                          })}
                        </div>
                      </section>
                    ) : null}

                    {effectiveOverview.attention.length > 0 ? (
                      <section
                        className={css['overviewSection']}
                        aria-label={t('overview.attention')}
                      >
                        <h4 className={css['sectionHeading']}>{t('overview.attention')}</h4>
                        <div className={css['overviewGrid']}>
                          {effectiveOverview.attention.map((item) => (
                            <article key={item.id} className={css['subCard']}>
                              <div className={css['subCardHead']}>
                                <strong className={css['subCardTitle']}>{item.short.title}</strong>
                                <span
                                  className={css['metaTag']}
                                >{`${item.kind} · ${item.severity}`}</span>
                              </div>
                              <p className={css['subCardBody']}>{item.short.line}</p>
                            </article>
                          ))}
                        </div>
                      </section>
                    ) : null}

                    {effectiveOverview.milestones.length > 0 ? (
                      <section
                        className={css['overviewSection']}
                        aria-label={t('overview.milestones')}
                      >
                        <h4 className={css['sectionHeading']}>{t('overview.milestones')}</h4>
                        <ul className={css['simpleList']}>
                          {effectiveOverview.milestones.map((ms) => (
                            <li key={ms.id}>{ms.title}</li>
                          ))}
                        </ul>
                      </section>
                    ) : null}

                    {effectiveOverview.risks.length > 0 ? (
                      <section className={css['overviewSection']} aria-label={t('overview.risks')}>
                        <h4 className={css['sectionHeading']}>{t('overview.risks')}</h4>
                        <ul className={css['simpleList']}>
                          {effectiveOverview.risks.map((risk) => (
                            <li key={risk.id}>{`${risk.title} (${risk.severity})`}</li>
                          ))}
                        </ul>
                      </section>
                    ) : null}
                  </div>
                )
              })()
            )}
          </div>
        ) : null}
      </div>
    </section>
  )
}
