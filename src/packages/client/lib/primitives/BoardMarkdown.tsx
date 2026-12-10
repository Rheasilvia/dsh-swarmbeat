import { Fragment, type ReactNode } from 'react'
import css from './BoardMarkdown.module.css'
import tokensCss from './tokens.module.css'

export interface BoardMarkdownRenderOptions {
  readonly knownSeqs?: ReadonlySet<number>
  readonly jumpPrefix?: string
  readonly onJumpSeq?: (seq: number) => void
  readonly asPhrasing?: boolean
}

export function BoardStatusTag({ tag }: { readonly tag: '[done]' | '[checkpoint]' }) {
  return (
    <span
      className={`${tokensCss['swarmTokens']} ${tag === '[done]' ? css['doneToken'] : css['checkpointToken']}`}
    >
      {tag}
    </span>
  )
}

function renderInlineTokens(text: string, options: BoardMarkdownRenderOptions): ReactNode {
  const pattern =
    /(\*\*[^*\n]+\*\*|`[^`\n]+`|@[#a-zA-Z0-9][a-zA-Z0-9_-]{0,23}|\[done\]|\[checkpoint\]|\B#\d+\b)/gu
  const parts: ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null = pattern.exec(text)

  while (match !== null) {
    const start = match.index
    const token = match[0]
    if (start > lastIndex) {
      parts.push(text.slice(lastIndex, start))
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      parts.push(
        <strong key={`${String(start)}-${token}`} className={css['mdBold']}>
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith('`') && token.endsWith('`')) {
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
      parts.push(<BoardStatusTag key={`${String(start)}-${token}`} tag="[done]" />)
    } else if (token === '[checkpoint]') {
      parts.push(<BoardStatusTag key={`${String(start)}-${token}`} tag="[checkpoint]" />)
    } else if (token.startsWith('#')) {
      const seqNum = Number(token.slice(1))
      if (options.knownSeqs?.has(seqNum) && options.onJumpSeq !== undefined) {
        const prefix = options.jumpPrefix ?? ''
        parts.push(
          <button
            key={`${String(start)}-${token}`}
            type="button"
            className={css['seqJumpButton']}
            aria-label={prefix.length > 0 ? `${prefix} #${String(seqNum)}` : `#${String(seqNum)}`}
            onClick={() => options.onJumpSeq?.(seqNum)}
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

export function renderBoardMarkdown(
  text: string,
  options: BoardMarkdownRenderOptions = {},
): ReactNode {
  const lines = text.split(/\r?\n/u)
  const blocks: ReactNode[] = []
  const asPhrasing = options.asPhrasing === true
  let idx = 0

  while (idx < lines.length) {
    const line = lines[idx] ?? ''
    const trimmed = line.trim()

    if (trimmed.length === 0) {
      idx += 1
      continue
    }

    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      const fence = trimmed.startsWith('```') ? '```' : '~~~'
      const codeLines: string[] = []
      idx += 1
      while (idx < lines.length) {
        const nextLine = lines[idx] ?? ''
        if (nextLine.trim().startsWith(fence)) {
          idx += 1
          break
        }
        codeLines.push(nextLine)
        idx += 1
      }
      blocks.push(
        asPhrasing ? (
          <span key={`code-${String(blocks.length)}`} className={css['mdCodeBlock']}>
            <code>{codeLines.join('\n')}</code>
          </span>
        ) : (
          <pre key={`code-${String(blocks.length)}`} className={css['mdCodeBlock']}>
            <code>{codeLines.join('\n')}</code>
          </pre>
        ),
      )
      continue
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/u.exec(trimmed)
    if (headingMatch?.[2] !== undefined) {
      blocks.push(
        asPhrasing ? (
          <span key={`h-${String(blocks.length)}`} className={css['mdHeading']}>
            {renderInlineTokens(headingMatch[2], options)}
          </span>
        ) : (
          <h5 key={`h-${String(blocks.length)}`} className={css['mdHeading']}>
            {renderInlineTokens(headingMatch[2], options)}
          </h5>
        ),
      )
      idx += 1
      continue
    }

    if (/^[-*]\s+/u.test(trimmed)) {
      const items: string[] = []
      while (idx < lines.length) {
        const current = (lines[idx] ?? '').trim()
        const match = /^[-*]\s+(.+)$/u.exec(current)
        if (match?.[1] === undefined) break
        items.push(match[1])
        idx += 1
      }
      blocks.push(
        asPhrasing ? (
          <span key={`ul-${String(blocks.length)}`} className={css['mdList']}>
            {items.map((item, itemIdx) => (
              <span key={itemIdx} className={css['mdListItem']}>
                {renderInlineTokens(item, options)}
              </span>
            ))}
          </span>
        ) : (
          <ul key={`ul-${String(blocks.length)}`} className={css['mdList']}>
            {items.map((item, itemIdx) => (
              <li key={itemIdx}>{renderInlineTokens(item, options)}</li>
            ))}
          </ul>
        ),
      )
      continue
    }

    if (/^\d+[.)]\s+/u.test(trimmed)) {
      const items: string[] = []
      while (idx < lines.length) {
        const current = (lines[idx] ?? '').trim()
        const match = /^\d+[.)]\s+(.+)$/u.exec(current)
        if (match?.[1] === undefined) break
        items.push(match[1])
        idx += 1
      }
      blocks.push(
        asPhrasing ? (
          <span key={`ol-${String(blocks.length)}`} className={css['mdOrderedList']}>
            {items.map((item, itemIdx) => (
              <span key={itemIdx} className={css['mdListItem']}>
                {renderInlineTokens(item, options)}
              </span>
            ))}
          </span>
        ) : (
          <ol key={`ol-${String(blocks.length)}`} className={css['mdOrderedList']}>
            {items.map((item, itemIdx) => (
              <li key={itemIdx}>{renderInlineTokens(item, options)}</li>
            ))}
          </ol>
        ),
      )
      continue
    }

    const paragraphLines: string[] = []
    while (idx < lines.length) {
      const current = lines[idx] ?? ''
      const currentTrimmed = current.trim()
      if (
        currentTrimmed.length === 0 ||
        currentTrimmed.startsWith('```') ||
        currentTrimmed.startsWith('~~~') ||
        /^#{1,4}\s+/u.test(currentTrimmed) ||
        /^[-*]\s+/u.test(currentTrimmed) ||
        /^\d+[.)]\s+/u.test(currentTrimmed)
      ) {
        break
      }
      paragraphLines.push(current)
      idx += 1
    }
    const paragraphContent = paragraphLines.map((pLine, pIdx) => (
      <Fragment key={pIdx}>
        {pIdx > 0 ? <br /> : null}
        {renderInlineTokens(pLine, options)}
      </Fragment>
    ))
    blocks.push(
      asPhrasing ? (
        <span key={`p-${String(blocks.length)}`} className={css['mdParagraph']}>
          {paragraphContent}
        </span>
      ) : (
        <p key={`p-${String(blocks.length)}`} className={css['mdParagraph']}>
          {paragraphContent}
        </p>
      ),
    )
  }

  if (asPhrasing) {
    return <span className={`${tokensCss['swarmTokens']} ${css['phrasing']}`}>{blocks}</span>
  }
  return <div className={`${tokensCss['swarmTokens']} ${css['blockContainer']}`}>{blocks}</div>
}
