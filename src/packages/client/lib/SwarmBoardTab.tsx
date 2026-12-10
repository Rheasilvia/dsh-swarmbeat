import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type {
  DecoratedBoardMessage,
  SwarmGraphSnapshot,
  SwarmMemberView,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
} from '../../protocol/index.ts'
import type { SwarmLocaleKey } from './locales.ts'
import css from './SwarmBoardTab.module.css'

export type SwarmBoardViewTab = 'board' | 'members' | 'graph' | 'overview'
export type OverviewRenderStatus = 'ready' | 'empty' | 'error'

export interface SwarmBoardTabProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview: SwarmOverviewView | null
  readonly overviewStatus: OverviewRenderStatus
  readonly overviewError?: string
  readonly initialTab?: SwarmBoardViewTab
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

const TAB_ORDER: readonly SwarmBoardViewTab[] = ['board', 'members', 'graph', 'overview']

const AGENT_COLORS = [
  '#4d6bfe',
  '#0f766e',
  '#b45309',
  '#7c3aed',
  '#be123c',
  '#0369a1',
  '#15803d',
  '#9333ea',
] as const

function colorForAgent(name: string): string {
  if (name === 'system') return '#b45309'
  let hash = 0
  for (const ch of name) {
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  }
  return AGENT_COLORS[hash % AGENT_COLORS.length] ?? '#4d6bfe'
}

function formatTime(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function renderMessageTokens(
  text: string,
  knownSeqs: ReadonlySet<number>,
  jumpPrefix: string,
  onJumpSeq: (seq: number) => void,
): ReactNode {
  const pattern = /(`[^`\n]+`|@[#a-zA-Z0-9][a-zA-Z0-9_-]{0,23}|\[done\]|\[checkpoint\]|\B#\d+\b)/g
  const parts: ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null = pattern.exec(text)

  while (match !== null) {
    const start = match.index
    const token = match[0]
    if (start > lastIndex) {
      parts.push(text.slice(lastIndex, start))
    }
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={`${String(start)}-${token}`} className={css['inlineCode']}>
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('@')) {
      parts.push(
        <span key={`${String(start)}-${token}`} className={css['mentionToken']}>
          {token}
        </span>,
      )
    } else if (token === '[done]') {
      parts.push(
        <span key={`${String(start)}-${token}`} className={css['doneToken']}>
          {token}
        </span>,
      )
    } else if (token === '[checkpoint]') {
      parts.push(
        <span key={`${String(start)}-${token}`} className={css['checkpointToken']}>
          {token}
        </span>,
      )
    } else if (token.startsWith('#')) {
      const seqNum = Number(token.slice(1))
      if (knownSeqs.has(seqNum)) {
        parts.push(
          <button
            key={`${String(start)}-${token}`}
            type="button"
            className={css['seqJumpButton']}
            aria-label={`${jumpPrefix} #${String(seqNum)}`}
            onClick={() => onJumpSeq(seqNum)}
          >
            {token}
          </button>,
        )
      } else {
        parts.push(token)
      }
    } else {
      parts.push(token)
    }
    lastIndex = start + token.length
    match = pattern.exec(text)
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }
  return parts.map((node, index) => <Fragment key={index}>{node}</Fragment>)
}

export function SwarmBoardTab({
  snapshot,
  messages,
  graph,
  overview,
  overviewStatus,
  overviewError,
  initialTab = 'board',
  t,
  onOpenWorkerChat,
}: SwarmBoardTabProps) {
  const baseId = useId()
  const [tabSelection, setTabSelection] = useState<{
    readonly base: SwarmBoardViewTab
    readonly tab: SwarmBoardViewTab
  }>({ base: initialTab, tab: initialTab })
  const activeTab = tabSelection.base === initialTab ? tabSelection.tab : initialTab
  const setActiveTab = (tab: SwarmBoardViewTab): void => {
    setTabSelection({ base: initialTab, tab })
  }
  const [searchQuery, setSearchQuery] = useState('')
  const [channelFilter, setChannelFilter] = useState('__all__')
  const [follow, setFollow] = useState(true)
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)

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

  const filteredMessages = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase()
    return messages.filter((msg) => {
      if (channelFilter !== '__all__' && msg.channel !== channelFilter) return false
      if (needle.length === 0) return true
      return (
        msg.text.toLowerCase().includes(needle) ||
        msg.agent.toLowerCase().includes(needle) ||
        `#${String(msg.seq)}`.includes(needle)
      )
    })
  }, [channelFilter, messages, searchQuery])

  useEffect(() => {
    if (activeTab !== 'board') return
    if (highlightedSeq !== null) {
      const target = feedRef.current?.querySelector<HTMLElement>(
        `[data-seq="${String(highlightedSeq)}"]`,
      )
      if (target !== null && target !== undefined && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'center' })
      }
      return
    }
    if (follow && filteredMessages.length > 0) {
      const lastMsg = filteredMessages[filteredMessages.length - 1]
      const node =
        lastMsg !== undefined
          ? feedRef.current?.querySelector<HTMLElement>(`[data-seq="${String(lastMsg.seq)}"]`)
          : null
      if (node !== null && node !== undefined && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [activeTab, filteredMessages, follow, highlightedSeq])

  function handleJumpSeq(seq: number): void {
    setChannelFilter('__all__')
    setSearchQuery('')
    setFollow(false)
    setHighlightedSeq(seq)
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

  const headSeq = snapshot?.head ?? messages[messages.length - 1]?.seq ?? 0
  const statusLabel =
    snapshot?.finished === true
      ? t('board.status.finished')
      : (snapshot?.counts.working ?? 0) > 0
        ? t('board.status.running')
        : t('board.status.waiting')

  const connectedToHovered = useMemo(() => {
    if (hoveredNodeId === null) return new Set<string>()
    const set = new Set<string>([hoveredNodeId])
    for (const edge of graph.edges) {
      if (edge.from === hoveredNodeId) set.add(edge.to)
      if (edge.to === hoveredNodeId) set.add(edge.from)
    }
    return set
  }, [graph.edges, hoveredNodeId])

  const graphLayout = useMemo(() => {
    const width = 640
    const height = 400
    const cx = width / 2
    const cy = height / 2
    const coordinator = graph.nodes.find((n) => n.role === 'coordinator') ?? graph.nodes[0]
    const others = graph.nodes.filter((n) => n !== coordinator)
    const radius = Math.min(138, 76 + others.length * 16)
    const coords = new Map<
      string,
      {
        readonly x: number
        readonly y: number
        readonly r: number
        readonly labelX: number
        readonly labelY: number
        readonly roleY: number
      }
    >()
    if (coordinator !== undefined) {
      coords.set(coordinator.id, {
        x: cx,
        y: cy,
        r: 24,
        labelX: cx + 38,
        labelY: cy - 4,
        roleY: cy + 10,
      })
    }
    others.forEach((node, idx) => {
      const angle = -Math.PI / 2 + (idx / Math.max(1, others.length)) * Math.PI * 2
      const x = cx + Math.cos(angle) * radius
      const y = cy + Math.sin(angle) * radius
      const aboveCenter = Math.sin(angle) < -0.25
      const labelY = aboveCenter ? y - 34 : y + 32
      coords.set(node.id, {
        x,
        y,
        r: 18,
        labelX: x,
        labelY,
        roleY: labelY + 13,
      })
    })
    return { width, height, coords }
  }, [graph.nodes])

  const edgeKeys = useMemo(
    () => new Set(graph.edges.map((e) => `${e.from}\u0000${e.to}`)),
    [graph.edges],
  )

  return (
    <section className={css['root']} aria-label={t('board.title')}>
      <header className={css['header']}>
        <div className={css['titleBlock']}>
          <h2 className={css['title']}>{snapshot?.title || t('board.title')}</h2>
          <p className={css['subtitle']}>{t('board.subtitle')}</p>
        </div>
        <div className={css['headerMeta']}>
          <output
            className={css['statusBadge']}
            data-finished={snapshot?.finished ? 'true' : 'false'}
          >
            {statusLabel}
          </output>
          <span className={css['headPill']}>{`#${String(headSeq)}`}</span>
        </div>
      </header>

      <div className={css['tablist']} role="tablist" aria-label={t('board.title')}>
        {TAB_ORDER.map((tabId, index) => {
          const selected = activeTab === tabId
          const label = t(`board.tabs.${tabId}`)
          return (
            <button
              key={tabId}
              ref={(el) => {
                tabRefs.current[tabId] = el
              }}
              id={`${baseId}-tab-${tabId}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${tabId}`}
              tabIndex={selected ? 0 : -1}
              className={css['tabButton']}
              onClick={() => setActiveTab(tabId)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              {label}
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
            <div className={css['toolbar']}>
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
                {follow ? t('board.followOn') : t('board.followOff')}
              </button>
            </div>

            {filteredMessages.length === 0 ? (
              <div className={css['emptyBox']}>{t('board.empty')}</div>
            ) : (
              <div ref={feedRef} className={css['feed']}>
                {filteredMessages.map((msg) => {
                  const isHighlighted = highlightedSeq === msg.seq
                  const accent = colorForAgent(msg.agent)
                  return (
                    <article
                      key={msg.seq}
                      data-seq={msg.seq}
                      data-testid="swarm-board-post"
                      data-highlighted={isHighlighted ? 'true' : undefined}
                      className={css['postCard']}
                      style={{ borderLeftColor: accent }}
                    >
                      <div className={css['postMeta']}>
                        <span className={css['postSeq']}>{`#${String(msg.seq)}`}</span>
                        <span className={css['postAuthor']} style={{ color: accent }}>
                          {`@${msg.agent}`}
                        </span>
                        {msg.channel !== 'main' ? (
                          <span className={css['postChannel']}>{`#${msg.channel}`}</span>
                        ) : null}
                        <span className={css['postTime']}>{formatTime(msg.time)}</span>
                      </div>
                      <div className={css['postBody']}>
                        {renderMessageTokens(msg.text, knownSeqs, t('board.jumpTo'), handleJumpSeq)}
                      </div>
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
          snapshot === null || snapshot.members.length === 0 ? (
            <div className={css['emptyBox']}>{t('members.empty')}</div>
          ) : (
            <div className={css['membersList']}>
              {snapshot.members.map((member) => {
                const canOpenChat =
                  onOpenWorkerChat !== undefined &&
                  member.role !== 'coordinator' &&
                  typeof member.dsh_session_id === 'string' &&
                  member.dsh_session_id.length > 0
                return (
                  <div key={member.name} className={css['memberRow']}>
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
                        <span className={css['memberStaticName']}>{`@${member.name}`}</span>
                      )}
                      <span className={css['rolePill']}>{member.role}</span>
                      <span className={css['statePill']} data-state={member.state}>
                        {member.state}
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
                  </div>
                )
              })}
            </div>
          )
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
          graph.nodes.length === 0 ? (
            <div className={css['emptyBox']}>{t('graph.empty')}</div>
          ) : (
            <div className={css['graphWrap']}>
              <p className={css['graphHint']}>{t('graph.hint')}</p>
              <svg
                className={css['graphSvg']}
                viewBox={`0 0 ${String(graphLayout.width)} ${String(graphLayout.height)}`}
                aria-label={t('graph.title')}
              >
                <defs>
                  <marker
                    id={`${baseId}-arrow`}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
                  </marker>
                </defs>

                {graph.edges.map((edge) => {
                  const from = graphLayout.coords.get(edge.from)
                  const to = graphLayout.coords.get(edge.to)
                  if (from === undefined || to === undefined) return null
                  const dx = to.x - from.x
                  const dy = to.y - from.y
                  const dist = Math.hypot(dx, dy) || 1
                  const hasReciprocal = edgeKeys.has(`${edge.to}\u0000${edge.from}`)
                  const offset = hasReciprocal ? 7 : 0
                  const nx = (-dy / dist) * offset
                  const ny = (dx / dist) * offset
                  const x1 = from.x + (dx / dist) * (from.r + 3) + nx
                  const y1 = from.y + (dy / dist) * (from.r + 3) + ny
                  const x2 = to.x - (dx / dist) * (to.r + 5) + nx
                  const y2 = to.y - (dy / dist) * (to.r + 5) + ny
                  const active =
                    hoveredNodeId !== null &&
                    (edge.from === hoveredNodeId || edge.to === hoveredNodeId)
                  const dimmed = hoveredNodeId !== null && !active
                  return (
                    <g
                      key={`${edge.from}->${edge.to}`}
                      className={css['graphEdgeGroup']}
                      data-active={active ? 'true' : undefined}
                      data-dimmed={dimmed ? 'true' : undefined}
                    >
                      <line
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        strokeWidth={1.25 + Math.min(2.5, edge.weight * 0.55)}
                        markerEnd={`url(#${baseId}-arrow)`}
                        className={css['graphEdgeLine']}
                      />
                      <text
                        x={(x1 + x2) / 2 + nx * 0.6}
                        y={(y1 + y2) / 2 + ny * 0.6 - 4}
                        textAnchor="middle"
                        className={css['graphEdgeWeight']}
                      >
                        {String(edge.weight)}
                      </text>
                    </g>
                  )
                })}

                {graph.nodes.map((node) => {
                  const pos = graphLayout.coords.get(node.id)
                  if (pos === undefined) return null
                  const active = hoveredNodeId !== null && connectedToHovered.has(node.id)
                  const dimmed = hoveredNodeId !== null && !active
                  const fill = colorForAgent(node.id)
                  const isCoord = node.role === 'coordinator'
                  return (
                    <g
                      key={node.id}
                      role="graphics-symbol"
                      aria-label={`@${node.id} (${node.role}, ${node.state})`}
                      data-testid={`swarm-graph-node-${node.id}`}
                      data-active={active ? 'true' : undefined}
                      data-dimmed={dimmed ? 'true' : undefined}
                      className={css['graphNodeGroup']}
                      tabIndex={0}
                      onMouseEnter={() => setHoveredNodeId(node.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      onFocus={() => setHoveredNodeId(node.id)}
                      onBlur={() => setHoveredNodeId(null)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          setHoveredNodeId((prev) => (prev === node.id ? null : node.id))
                        }
                      }}
                    >
                      <circle cx={pos.x} cy={pos.y} r={pos.r} fill={fill} />
                      <text
                        x={pos.labelX}
                        y={pos.labelY}
                        textAnchor={isCoord ? 'start' : 'middle'}
                        className={css['graphNodeLabel']}
                      >
                        {`@${node.id}`}
                      </text>
                      <text
                        x={pos.labelX}
                        y={pos.roleY}
                        textAnchor={isCoord ? 'start' : 'middle'}
                        className={css['graphNodeRole']}
                      >
                        {node.role}
                      </text>
                    </g>
                  )
                })}
              </svg>
            </div>
          )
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
          overviewStatus === 'error' ? (
            <div className={css['errorBox']} data-testid="swarm-overview-error" role="alert">
              <strong>{t('overview.error')}</strong>
              {overviewError !== undefined && overviewError.length > 0 ? (
                <span>{`: ${overviewError}`}</span>
              ) : null}
            </div>
          ) : overviewStatus === 'empty' || overview === null ? (
            <div className={css['emptyBox']} data-testid="swarm-overview-empty">
              {t('overview.empty')}
            </div>
          ) : (
            <div className={css['overviewStack']}>
              {overview.as_of_seq < headSeq ? (
                <output className={css['staleBanner']} data-testid="swarm-overview-stale">
                  {`${t('overview.stale')} (#${String(overview.as_of_seq)} < #${String(headSeq)})`}
                </output>
              ) : null}

              <article className={css['overviewCard']}>
                <div className={css['overviewHeader']}>
                  <h3 className={css['overviewGoal']}>{overview.goal.title}</h3>
                  <span className={css['phasePill']}>
                    {`${t('overview.phase')}: ${overview.phase.label} (${String(overview.phase.index)}/${String(overview.phase.total)})`}
                  </span>
                </div>
                <p className={css['overviewHeadline']}>{overview.headline}</p>
                <p className={css['overviewSummary']}>{overview.running_summary}</p>
                <div className={css['overviewAsOf']}>
                  {`${t('overview.asOf')} #${String(overview.as_of_seq)}`}
                </div>
              </article>

              {overview.workstreams.length > 0 ? (
                <section className={css['overviewSection']} aria-label={t('overview.workstreams')}>
                  <h4 className={css['sectionHeading']}>{t('overview.workstreams')}</h4>
                  <div className={css['overviewGrid']}>
                    {overview.workstreams.map((ws) => (
                      <article key={ws.id} className={css['subCard']}>
                        <div className={css['subCardHead']}>
                          <strong className={css['subCardTitle']}>{ws.short.title}</strong>
                          <span className={css['statePill']} data-state={ws.state}>
                            {ws.state}
                          </span>
                        </div>
                        <p className={css['subCardBody']}>{ws.short.line}</p>
                      </article>
                    ))}
                  </div>
                </section>
              ) : null}

              {overview.attention.length > 0 ? (
                <section className={css['overviewSection']} aria-label={t('overview.attention')}>
                  <h4 className={css['sectionHeading']}>{t('overview.attention')}</h4>
                  <div className={css['overviewGrid']}>
                    {overview.attention.map((item) => (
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

              {overview.milestones.length > 0 ? (
                <section className={css['overviewSection']} aria-label={t('overview.milestones')}>
                  <h4 className={css['sectionHeading']}>{t('overview.milestones')}</h4>
                  <ul className={css['simpleList']}>
                    {overview.milestones.map((ms) => (
                      <li key={ms.id}>{ms.title}</li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {overview.risks.length > 0 ? (
                <section className={css['overviewSection']} aria-label={t('overview.risks')}>
                  <h4 className={css['sectionHeading']}>{t('overview.risks')}</h4>
                  <ul className={css['simpleList']}>
                    {overview.risks.map((risk) => (
                      <li key={risk.id}>{`${risk.title} (${risk.severity})`}</li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          )
        ) : null}
      </div>
    </section>
  )
}
