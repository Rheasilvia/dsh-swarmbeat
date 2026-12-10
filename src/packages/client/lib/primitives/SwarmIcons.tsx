import css from './SwarmIcons.module.css'

export interface SwarmGlyphProps {
  readonly size?: number
  readonly strokeWidth?: number
  readonly className?: string | undefined
}

export function SwarmGlyph({ size = 14, strokeWidth = 1.5, className }: SwarmGlyphProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx={8} cy={3.5} r={1.75} />
      <circle cx={3.5} cy={12} r={1.75} />
      <circle cx={12.5} cy={12} r={1.75} />
      <path d="M6.9 4.9 4.5 10.4M9.1 4.9l2.4 5.5M5.25 12h5.5" />
    </svg>
  )
}

export interface ChevronIconProps {
  readonly open: boolean
  readonly direction?: 'down' | 'right'
  readonly className?: string | undefined
}

export function ChevronIcon({ open, direction = 'down', className }: ChevronIconProps) {
  const openClass = direction === 'right' ? css['chevronRightOpen'] : css['chevronDownOpen']
  const classes = [css['chevron'], open ? openClass : undefined, className]
    .filter((entry): entry is string => entry !== undefined && entry.length > 0)
    .join(' ')

  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 12 12"
      fill="none"
      className={classes}
      aria-hidden="true"
    >
      <path
        d={direction === 'right' ? 'M4.2 2.8 7.6 6 4.2 9.2' : 'M3 4.5 6 7.5 9 4.5'}
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ToStartIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 2.5v7M9.5 2.5 4.5 6l5 3.5V2.5Z" fill="currentColor" />
    </svg>
  )
}

export function PrevStepIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M7.5 2.5 3.5 6l4 3.5"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function PlayIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M3 2.3 9.5 6 3 9.7V2.3Z" fill="currentColor" />
    </svg>
  )
}

export function PauseIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <rect x={2.5} y={2.5} width={2.5} height={7} fill="currentColor" />
      <rect x={7} y={2.5} width={2.5} height={7} fill="currentColor" />
    </svg>
  )
}
