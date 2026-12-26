import type { JsonTreeProps, MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { memo } from 'react'

export const MarkdownText = memo(function MarkdownText({
  text,
}: {
  readonly text: string
  readonly streaming?: boolean
  readonly labels: MarkdownLabels
}) {
  return <div>{text}</div>
})

export function JsonTree({ data, label }: JsonTreeProps) {
  return (
    <div role={label !== undefined ? 'region' : undefined} aria-label={label}>
      {JSON.stringify(data)}
    </div>
  )
}
