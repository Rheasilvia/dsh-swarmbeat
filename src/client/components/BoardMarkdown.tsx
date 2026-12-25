import { Fragment, type ReactNode } from 'react'
import { cx } from './class-names.ts'
import tokensCss from './tokens.module.css'
import primitives from './primitives.module.css'
import css from './BoardMarkdown.module.css'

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
    if (start > lastIndex) parts.push(text.slice(lastIndex, start))
    const key = `${String(start)}-${token}`
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      parts.push(
        <strong key={key} className={css['mdBold']}>
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={key} className={css['inlineCode']}>
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('@')) {
      parts.push(
        <span key={key} className={css['mentionToken']}>
          {token}
        </span>,
      )
    } else if (token === '[done]' || token === '[checkpoint]') {
      parts.push(<BoardStatusTag key={key} tag={token} />)
    } else if (token.startsWith('#')) {
      const seqNum = Number(token.slice(1))
      if (options.knownSeqs?.has(seqNum) && options.onJumpSeq !== undefined) {
        const prefix = options.jumpPrefix ?? ''
        parts.push(
          <button
            key={key}
            type="button"
            className={cx(primitives['focusRing'], css['seqJumpButton'])}
            aria-label={prefix ? `${prefix} #${String(seqNum)}` : `#${String(seqNum)}`}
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

  if (lastIndex < text.length) parts.push(text.slice(lastIndex))
  return parts
}

const isBlockBoundary = (trimmed: string): boolean =>
  !trimmed ||
  trimmed.startsWith('```') ||
  trimmed.startsWith('~~~') ||
  /^(?:#{1,4}|[-*]|\d+[.)])\s+/u.test(trimmed)

export function renderBoardMarkdown(
  text: string,
  options: BoardMarkdownRenderOptions = {},
): ReactNode {
  const lines = text.split(/\r?\n/u)
  const blocks: ReactNode[] = []
  const asPhrasing = options.asPhrasing === true
  const ListItemTag = asPhrasing ? 'span' : 'li'
  let idx = 0

  while (idx < lines.length) {
    const line = lines[idx] ?? ''
    const trimmed = line.trim()

    if (!trimmed) {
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
      const Tag = asPhrasing ? 'span' : 'pre'
      blocks.push(
        <Tag key={`code-${String(blocks.length)}`} className={css['mdCodeBlock']}>
          <code>{codeLines.join('\n')}</code>
        </Tag>,
      )
      continue
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/u.exec(trimmed)
    if (headingMatch?.[2] !== undefined) {
      const Tag = asPhrasing ? 'span' : 'h5'
      blocks.push(
        <Tag key={`h-${String(blocks.length)}`} className={css['mdHeading']}>
          {renderInlineTokens(headingMatch[2], options)}
        </Tag>,
      )
      idx += 1
      continue
    }

    const ordered = /^\d+[.)]\s+/u.test(trimmed)
    if (ordered || /^[-*]\s+/u.test(trimmed)) {
      const itemRe = ordered ? /^\d+[.)]\s+(.+)$/u : /^[-*]\s+(.+)$/u
      const items: Array<{ readonly lineNo: number; readonly text: string }> = []
      while (idx < lines.length) {
        const match = itemRe.exec((lines[idx] ?? '').trim())
        if (match?.[1] === undefined) break
        items.push({ lineNo: idx, text: match[1] })
        idx += 1
      }
      const Tag = asPhrasing ? 'span' : ordered ? 'ol' : 'ul'
      blocks.push(
        <Tag
          key={`${ordered ? 'ol' : 'ul'}-${String(blocks.length)}`}
          className={ordered ? css['mdOrderedList'] : css['mdList']}
        >
          {items.map((item) => (
            <ListItemTag
              key={`li-${String(item.lineNo)}`}
              className={asPhrasing ? css['mdListItem'] : undefined}
            >
              {renderInlineTokens(item.text, options)}
            </ListItemTag>
          ))}
        </Tag>,
      )
      continue
    }

    const paragraphLines: Array<{ readonly lineNo: number; readonly text: string }> = []
    while (idx < lines.length) {
      const current = lines[idx] ?? ''
      if (isBlockBoundary(current.trim())) break
      paragraphLines.push({ lineNo: idx, text: current })
      idx += 1
    }
    const Tag = asPhrasing ? 'span' : 'p'
    const firstLineNo = paragraphLines[0]?.lineNo ?? idx
    blocks.push(
      <Tag key={`p-${String(blocks.length)}`} className={css['mdParagraph']}>
        {paragraphLines.map((pLine) => (
          <Fragment key={`pl-${String(pLine.lineNo)}`}>
            {pLine.lineNo > firstLineNo ? <br /> : null}
            {renderInlineTokens(pLine.text, options)}
          </Fragment>
        ))}
      </Tag>,
    )
  }

  const RootTag = asPhrasing ? 'span' : 'div'
  return (
    <RootTag
      className={`${tokensCss['swarmTokens']} ${asPhrasing ? css['phrasing'] : css['blockContainer']}`}
    >
      {blocks}
    </RootTag>
  )
}
