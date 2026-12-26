import type { CSSProperties } from 'react'
import type { PositionedGraphNode } from '@client/features/graph/layout/topology'
import css from './GraphMessageSignal.module.css'

const trail = Array.from({ length: 15 }, (_, index) => (index + 1) / 15)

interface EdgeSignalProps {
  readonly path: string
  readonly width: number
  readonly broadcast: boolean
  readonly markerId: string
}

export function EdgeSignal({ path, width, broadcast, markerId }: EdgeSignalProps) {
  return (
    <g className={css['signal']} aria-hidden="true" data-signal="edge">
      <path
        className={css['route']}
        d={path}
        strokeWidth={width + 0.8}
        strokeDasharray={broadcast ? '5 4' : undefined}
        markerEnd={`url(#${markerId}-signal)`}
      />
      <g className={css['packet']} style={{ '--signal-path': `path("${path}")` } as CSSProperties}>
        {trail.map((lag) => (
          <circle
            key={lag}
            className={css['traveller']}
            r={3.9 - 2.85 * lag}
            opacity={1 - 0.86 * lag}
            style={{ animationDelay: `calc(var(--signal-duration) * ${0.165 * lag})` }}
          />
        ))}
        <g className={css['traveller']} data-signal="head">
          <circle r={12} opacity={0.1} />
          <circle r={8.5} opacity={0.22} />
          <circle r={5.2} stroke="var(--swarm-graph-halo)" strokeWidth={1.6} />
          <circle r={2.6} fill="var(--swarm-on-color)" />
        </g>
      </g>
    </g>
  )
}

interface NodeSignalProps {
  readonly position: PositionedGraphNode
  readonly sending: boolean
}

export function NodeSignal({ position, sending }: NodeSignalProps) {
  const { x, y, width, height } = position
  const pill = { x: x - width / 2, y: y - height / 2, width, height, rx: height / 2 }
  return (
    <g className={css['signal']} aria-hidden="true" data-signal={sending ? 'send' : 'receive'}>
      <rect {...pill} className={css['echo']} />
      <g className={css['outline']}>
        <rect {...pill} fillOpacity={0.085} strokeWidth={1.8} />
        <circle cx={pill.x + width - 11} cy={y} r={5.9} fill="none" strokeWidth={1.4} />
      </g>
    </g>
  )
}
