import type { ReactNode } from 'react'
import type { StageArtifactView } from '@shared'
import { isUnifiedDiffPath } from '@client/features/stage/viewers/diff'

export function StageKindIcon({
  kind,
  target,
  className,
}: {
  readonly kind: StageArtifactView['kind']
  readonly target: string
  readonly className?: string | undefined
}) {
  const lower = target.toLowerCase()
  let pathNode: ReactNode

  if (kind === 'model3d') {
    pathNode = (
      <path d="M8 1.5 13.5 4.7v6.6L8 14.5 2.5 11.3V4.7L8 1.5Zm0 0v6.5m0 0 5.5-3.3M8 8 2.5 4.7" />
    )
  } else if (kind === 'mermaid') {
    pathNode = (
      <>
        <rect x="2" y="2" width="4.5" height="3.5" rx="0.8" />
        <rect x="9.5" y="10.5" width="4.5" height="3.5" rx="0.8" />
        <path d="M6.5 3.75H11v6.75" />
      </>
    )
  } else if (kind === 'markdown') {
    pathNode = (
      <>
        <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
        <path d="M5 6h6M5 9h6M5 11.5h3.5" />
      </>
    )
  } else if (kind === 'pdf') {
    pathNode = (
      <>
        <path d="M4 2h5.5L13 5.5V14H4V2Z" />
        <path d="M9.5 2v3.5H13M6 9h4M6 11.5h3" />
      </>
    )
  } else if (kind === 'data') {
    pathNode = lower.endsWith('.json') ? (
      <path d="M5.5 2.5C4 2.5 4 4 4 5.5S3 8 2 8c1 0 2 1 2 2.5s0 3 1.5 3m5-11c1.5 0 1.5 1.5 1.5 3s1 2.5 2 2.5c-1 0-2 1-2 2.5s0 3-1.5 3" />
    ) : (
      <>
        <rect x="2" y="2.5" width="12" height="11" rx="1.2" />
        <path d="M2 6.2h12M2 9.8h12M6.8 6.2v7.3" />
      </>
    )
  } else if (kind === 'image' || kind === 'svg') {
    pathNode = (
      <>
        <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
        <path d="m3.5 11 3-3 2.5 2 2-2.2 2.5 3.2" />
      </>
    )
  } else if (kind === 'audio') {
    pathNode = <path d="M3 10V6m3 6V4m3 7V5m3 5V6m2 3V7" />
  } else if (kind === 'code') {
    pathNode = isUnifiedDiffPath(target) ? (
      <>
        <rect x="2.5" y="2" width="11" height="12" rx="1.5" />
        <path d="M8 4.8v3.4M6.3 6.5h3.4M6.3 11.2h3.4" />
      </>
    ) : (
      <path d="M5.2 4.5 2 8l3.2 3.5M10.8 4.5 14 8l-3.2 3.5M9.2 3.5 6.8 12.5" />
    )
  } else if (kind === 'video') {
    pathNode = (
      <>
        <rect x="2" y="3" width="12" height="10" rx="1.5" />
        <path d="m6.5 5.8 4 2.2-4 2.2V5.8Z" />
      </>
    )
  } else {
    pathNode = (
      <>
        <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
        <path d="M2 5.5h12M6 8.5 4.5 10 6 11.5m4-3 1.5 1.5-1.5 1.5" />
      </>
    )
  }

  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {pathNode}
    </svg>
  )
}
