import css from './SwarmIcons.module.css'
import tokensCss from './tokens.module.css'

export interface SwarmGlyphProps {
  readonly size?: number
}

export function SwarmGlyph({ size = 14 }: SwarmGlyphProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={`${tokensCss['swarmTokens']} ${css['bee']}`}
      aria-hidden="true"
    >
      <path d="M8 1 9.7 2V4L8 5 6.3 4V2Z" />
      <path d="M7.5 6 1.5 11.6 1.8 10C-2 7.5 2 1 6 4.8Z" />
      <path d="M8.5 6 14.5 11.6 14.2 10C18 7.5 14 1 10 4.8Z" />
      <path
        className={css['abdomen']}
        d="M6.7 8H9.3L10.5 10H5.5ZM5 10.7H11L11.5 11.5 11 12.3H5L4.5 11.5ZM5.5 13H10.5L9.3 15H6.7Z"
      />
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
