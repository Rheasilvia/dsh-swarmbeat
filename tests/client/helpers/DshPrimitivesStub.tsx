import type { JsonTreeProps, MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { memo } from 'react'

export const MarkdownText = memo(function MarkdownText({
  text,
}: {
  readonly text: string
  readonly streaming?: boolean
  readonly labels: MarkdownLabels
}) {
  return <div data-testid="dsh-markdown-text">{text}</div>
})

export function JsonTree({ data, label }: JsonTreeProps) {
  return (
    <div data-testid="dsh-json-tree" aria-label={label}>
      {JSON.stringify(data)}
    </div>
  )
}
