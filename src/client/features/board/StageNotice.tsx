import type { ReactNode } from 'react'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import overviewCss from './SwarmOverviewPane.module.css'
import css from './SwarmStagePane.module.css'

export interface StageNoticeProps {
  readonly testId: string
  readonly title: string
  readonly target: string
  readonly subtitle?: string
  readonly isAlert?: boolean
  readonly children?: ReactNode
}

export function StageNotice({
  testId,
  title,
  target,
  subtitle,
  isAlert = false,
  children,
}: StageNoticeProps) {
  return (
    <div
      role={isAlert ? 'alert' : undefined}
      data-testid={testId}
      className={cx(primitives['col'], overviewCss['subCard'], css['notice'])}
    >
      <strong>{title}</strong>
      {subtitle !== undefined ? <span>{subtitle}</span> : null}
      <code className={cx(primitives['mono'], css['pathCode'])}>{target}</code>
      {children}
    </div>
  )
}
