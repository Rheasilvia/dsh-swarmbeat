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
      viewBox="0 0 36 36"
      className={`${tokensCss['swarmTokens']} ${css['bee']}`}
      aria-hidden="true"
    >
      <g transform="translate(.6 .6) scale(.348) translate(2 3) rotate(-28 49 62)">
        <path d="M36 35C25 27 16 6 30 1Q48 -5 47 35ZM51 35C53 5 78 2 78 16Q78 27 63 35Z" />
        <path
          fillRule="evenodd"
          d="M5 62Q18 40 39 40H70A22 22 0 0 1 70 84H39Q18 84 5 62ZM81 60A4.4 4.4 0 1 1 72.2 60A4.4 4.4 0 1 1 81 60Z"
        />
        <path
          className={css['abdomen']}
          d="M31 41Q21 62 31 83Q34 84 39 84H45Q35 62 45 40H39Q34 40 31 41ZM54 40Q44 62 54 84H67Q57 62 67 40Z"
        />
      </g>
    </svg>
  )
}

export function SwarmOutlineIcon() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g transform="rotate(-28 8.5 10)">
        <path d="M6.25 6.75C3.5 5.25 3.5 1.5 5.75 1.5C7.5 1.5 8.5 3.5 8.5 6.75C8.75 4.5 9.5 2.5 11.25 2.5C13.75 2.5 13.25 5.5 10.5 6.75" />
        <path d="M1.25 10Q3.5 6.75 6.5 6.75H11.5A3.25 3.25 0 0 1 11.5 13.25H6.5Q3.5 13.25 1.25 10Z" />
        <path d="M6.5 6.75Q4.75 10 6.5 13.25M9.5 6.75Q7.75 10 9.5 13.25" />
        <circle cx="12" cy="9.75" r=".75" fill="currentColor" stroke="none" />
      </g>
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
    <svg width={14} height={14} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <rect x={2.6} y={2.9} width={1.8} height={8.2} rx={0.75} />
      <path d="M5.48 6.6Q4.85 7 5.48 7.4L10.57 10.65Q11.2 11.05 11.2 10.3V3.7Q11.2 2.95 10.57 3.35Z" />
    </svg>
  )
}

export function PrevStepIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <path d="M4.55 6.4L8.2 2.75A0.85 0.85 0 0 1 9.4 3.95L6.35 7L9.4 10.05A0.85 0.85 0 0 1 8.2 11.25L4.55 7.6Q3.95 7 4.55 6.4Z" />
    </svg>
  )
}

export function NextStepIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <path d="M9.45 6.4L5.8 2.75A0.85 0.85 0 0 0 4.6 3.95L7.65 7L4.6 10.05A0.85 0.85 0 0 0 5.8 11.25L9.45 7.6Q10.05 7 9.45 6.4Z" />
    </svg>
  )
}

export function PlayIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <path d="M4.2 3.55Q4.2 2.75 4.89 3.16L10.66 6.59Q11.35 7 10.66 7.41L4.89 10.84Q4.2 11.25 4.2 10.45Z" />
    </svg>
  )
}

export function PauseIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <rect x={3.25} y={2.75} width={2.75} height={8.5} rx={0.85} />
      <rect x={8} y={2.75} width={2.75} height={8.5} rx={0.85} />
    </svg>
  )
}
