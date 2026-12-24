import { memo, useMemo, useRef } from 'react'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { CanvasZoomControls } from '@client/components/CanvasZoomControls'
import { MemberAvatarSvg } from '@client/components/MemberAvatar'
import { formatViewBox } from '@client/domain/canvas-viewport'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { useCanvasViewport, type CanvasViewport } from '@client/hooks/useCanvasViewport'
import css from './SwarmHiveCanvas.module.css'
import { hexPoints, layoutHexGrid } from './hex-grid.ts'
import type { HiveGroup, HiveSummary } from './hive.ts'

export interface SwarmHiveCanvasProps {
  readonly swarmId: string | null
  readonly finished: boolean
  readonly summary: HiveSummary
  readonly coordinatorSending: boolean
  readonly selectedNodeId: string | null
  readonly selectedGroupId: string | null
  readonly viewport: CanvasViewport
  readonly t: Translate<SwarmLocaleKey>
  readonly onViewportChange: (next: CanvasViewport) => void
  readonly onSelectNode: (nodeId: string) => void
  readonly onSelectGroup: (group: HiveGroup) => void
}

const HEX_RADIUS = 78

function truncateLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return `${text.slice(0, maxLen - 1)}…`
}

function gridSlotOffset(
  slotIndex: number,
  slotCount: number,
): { readonly dx: number; readonly dy: number } {
  if (slotCount <= 1) {
    return { dx: 0, dy: 12 }
  }
  const cols = 2
  const row = Math.floor(slotIndex / cols)
  const col = slotIndex % cols
  const rowCount = Math.min(cols, slotCount - row * cols)
  return {
    dx: (col - (rowCount - 1) / 2) * 58,
    dy: slotCount <= 2 ? 12 : 2 + row * 36,
  }
}

export const SwarmHiveCanvas = memo(function SwarmHiveCanvas({
  swarmId,
  finished,
  summary,
  coordinatorSending,
  selectedNodeId,
  selectedGroupId,
  viewport,
  t,
  onViewportChange,
  onSelectNode,
  onSelectGroup,
}: SwarmHiveCanvasProps) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const grid = useMemo(() => layoutHexGrid(summary.groups, HEX_RADIUS), [summary.groups])
  const { viewBox, isPanning, zoomControls, svgHandlers } = useCanvasViewport({
    svgRef,
    baseViewBox: grid.viewBox,
    viewport,
    onViewportChange,
    resetKey: swarmId,
  })
  const coordPoints = useMemo(
    () => hexPoints(grid.coordinatorPoint.x, grid.coordinatorPoint.y, HEX_RADIUS),
    [grid.coordinatorPoint.x, grid.coordinatorPoint.y],
  )
  const coordState = finished ? 'done' : 'active'
  const coordId = summary.coordinatorId
  const coordSelected = coordId !== null && selectedNodeId === coordId
  const coordSummaryText = summary.hasHostTasks
    ? `${String(summary.doneTasks)}${t('graph.hiveDoneOf')}${String(summary.totalTasks)} ${t('graph.hiveDoneSummary')}`
    : `${String(summary.doneGroups)}${t('graph.hiveDoneOf')}${String(summary.totalGroups)} ${t('graph.hiveDoneSummary')}`
  const canvasLabel = t('graph.hiveCanvasLabel')

  return (
    <div className={css['wrap']}>
      <svg
        ref={svgRef}
        aria-label={canvasLabel}
        data-testid="swarm-hive-canvas"
        viewBox={formatViewBox(viewBox)}
        data-panning={isPanning ? 'true' : undefined}
        className={css['svg']}
        {...svgHandlers}
      >
        <g
          role="graphics-symbol"
          tabIndex={0}
          aria-current={coordSelected ? 'true' : undefined}
          aria-label={`@${summary.coordinatorName} (${t('graph.hiveCoordinatorRole')}, ${coordSummaryText})`}
          data-testid="swarm-hive-coordinator"
          data-state={coordState}
          data-sending={coordinatorSending ? 'true' : undefined}
          data-selected={coordSelected ? 'true' : undefined}
          className={css['hexGroup']}
          onClick={() => {
            if (coordId !== null) onSelectNode(coordId)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              if (coordId !== null) onSelectNode(coordId)
            }
          }}
        >
          <polygon
            points={coordPoints}
            className={css['hexShape']}
            data-state={coordState}
            data-sending={coordinatorSending ? 'true' : undefined}
            data-selected={coordSelected ? 'true' : undefined}
          />
          <MemberAvatarSvg
            memberRole="coordinator"
            name={summary.coordinatorName}
            x={grid.coordinatorPoint.x - 22}
            y={grid.coordinatorPoint.y - 44}
            size={44}
          />
          <text
            x={grid.coordinatorPoint.x}
            y={grid.coordinatorPoint.y + 18}
            textAnchor="middle"
            className={css['hexTitle']}
          >
            {t('graph.hiveCoordinatorRole')}
          </text>
          <text
            x={grid.coordinatorPoint.x}
            y={grid.coordinatorPoint.y + 34}
            textAnchor="middle"
            className={css['hexSub']}
          >
            {coordSummaryText}
          </text>
        </g>

        {grid.tiles.map((tile) => {
          const isSelected = selectedGroupId === tile.group.id
          const hasOverflow = tile.group.members.length > 4
          const visibleMembers = tile.group.members.slice(0, hasOverflow ? 3 : 4)
          const overflowCount = hasOverflow ? tile.group.members.length - 3 : 0
          const slotCount = hasOverflow ? 4 : visibleMembers.length
          const overflowSlot = hasOverflow ? gridSlotOffset(3, slotCount) : null

          return (
            <g key={tile.group.id} className={css['hexTile']} data-state={tile.group.state}>
              <g
                role="graphics-symbol"
                tabIndex={0}
                aria-current={isSelected ? 'true' : undefined}
                aria-label={`${t('graph.hiveGroupPrefix')}: ${tile.group.title} (${String(tile.group.doneCount)}/${String(tile.group.totalCount)}, ${tile.group.state}, ${String(tile.group.members.length)} ${t('graph.hiveMembersUnit')})`}
                data-testid={`swarm-hive-hex-${tile.group.id}`}
                data-state={tile.group.state}
                data-sending={tile.group.isSending ? 'true' : undefined}
                data-selected={isSelected ? 'true' : undefined}
                data-cx={tile.cx.toFixed(1)}
                data-cy={tile.cy.toFixed(1)}
                className={css['hexGroup']}
                onClick={() => onSelectGroup(tile.group)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onSelectGroup(tile.group)
                  }
                }}
              >
                <polygon
                  points={tile.points}
                  className={css['hexShape']}
                  data-state={tile.group.state}
                  data-sending={tile.group.isSending ? 'true' : undefined}
                  data-selected={isSelected ? 'true' : undefined}
                />
                <text
                  x={tile.cx}
                  y={tile.cy - tile.radius * 0.44}
                  textAnchor="middle"
                  className={css['hexTitle']}
                >
                  {truncateLabel(tile.group.title, 18)}
                </text>
                <text
                  x={tile.cx}
                  y={tile.cy - tile.radius * 0.27}
                  textAnchor="middle"
                  className={css['hexSub']}
                >
                  {`${String(tile.group.doneCount)}/${String(tile.group.totalCount)}`}
                </text>
                {overflowSlot !== null ? (
                  <g data-testid={`swarm-hive-overflow-${tile.group.id}`}>
                    <rect
                      x={tile.cx + overflowSlot.dx - 13}
                      y={tile.cy + overflowSlot.dy - 9}
                      width={26}
                      height={18}
                      rx={9}
                      className={css['overflowBg']}
                    />
                    <text
                      x={tile.cx + overflowSlot.dx}
                      y={tile.cy + overflowSlot.dy + 3.5}
                      textAnchor="middle"
                      className={css['overflowText']}
                    >
                      {`+${String(overflowCount)}`}
                    </text>
                  </g>
                ) : null}
              </g>

              {visibleMembers.map((member, idx) => {
                const { dx, dy } = gridSlotOffset(idx, slotCount)
                const mx = tile.cx + dx
                const my = tile.cy + dy
                const memberSelected = selectedNodeId === member.id
                const avatarSize = slotCount <= 1 ? 34 : 24
                const avatarHalf = avatarSize / 2
                const labelOffsetY = slotCount <= 1 ? 27 : 20
                return (
                  <g
                    key={member.id}
                    role="graphics-symbol"
                    tabIndex={0}
                    aria-current={memberSelected ? 'true' : undefined}
                    aria-label={`@${member.displayName} (${member.displayRole}, ${member.displayState})`}
                    data-testid={`swarm-hive-member-${member.id}`}
                    data-selected={memberSelected ? 'true' : undefined}
                    className={css['memberHit']}
                    onClick={(event) => {
                      event.stopPropagation()
                      onSelectNode(member.id)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        event.stopPropagation()
                        onSelectNode(member.id)
                      }
                    }}
                  >
                    <MemberAvatarSvg
                      memberRole={member.displayRole}
                      name={member.displayName}
                      x={mx - avatarHalf}
                      y={my - avatarHalf}
                      size={avatarSize}
                      killed={member.killed}
                    />
                    <text
                      x={mx}
                      y={my + labelOffsetY}
                      textAnchor="middle"
                      className={css['memberName']}
                    >
                      {truncateLabel(member.displayName, slotCount <= 1 ? 11 : 8)}
                    </text>
                  </g>
                )
              })}
            </g>
          )
        })}
      </svg>
      <CanvasZoomControls controls={zoomControls} t={t} />
    </div>
  )
})
