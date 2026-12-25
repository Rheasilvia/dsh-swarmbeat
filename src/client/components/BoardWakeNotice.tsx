import { useId, useState } from 'react'
import type { ParsedBoardWakePayload } from '@client/domain/board-wake-parser'
import { colorForBoardAgent } from '@client/domain/member-display'
import { BoardStatusTag, renderBoardMarkdown } from './BoardMarkdown.tsx'
import { ChevronIcon, SwarmGlyph } from './SwarmIcons.tsx'
import { cx } from './class-names.ts'
import tokensCss from './tokens.module.css'
import primitives from './primitives.module.css'
import css from './BoardWakeNotice.module.css'

export interface BoardWakeNoticeProps {
  readonly parsed: ParsedBoardWakePayload | null
  readonly rawBodyText: string
  readonly summary: string
  readonly surface: 'block' | 'phrasing'
  readonly testIdPrefix: 'swarm-board-wake' | 'swarm-legacy-wake'
  readonly clock?: string
  readonly iso?: string
  readonly boardLabel: string
  readonly showRawLabel: string
  readonly hideRawLabel: string
  readonly onOpenBoard?: () => void
}

export function BoardWakeNotice({
  parsed,
  rawBodyText,
  summary,
  surface,
  testIdPrefix,
  clock,
  iso,
  boardLabel,
  showRawLabel,
  hideRawLabel,
  onOpenBoard,
}: BoardWakeNoticeProps) {
  const [open, setOpen] = useState(false)
  const [showRaw, setShowRaw] = useState(false)
  const bodyId = useId()
  const isPhrasing = surface === 'phrasing'
  const hasParsedItems = parsed !== null && parsed.items.length > 0
  const Block = isPhrasing ? 'span' : 'div'

  const headerControls = (
    <>
      <button
        type="button"
        className={cx(
          primitives['row'],
          primitives['grow'],
          primitives['focusRing'],
          css['headerToggle'],
        )}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span
          className={cx(primitives['inlineRow'], primitives['shrink0'], css['glyph'])}
          aria-hidden="true"
        >
          <SwarmGlyph size={13} />
        </span>
        <span className={cx(primitives['grow'], primitives['ellipsis'])}>{summary}</span>
        {clock !== undefined && clock.length > 0 ? (
          <time
            className={cx(primitives['shrink0'], primitives['tabular'], css['clock'])}
            dateTime={iso}
          >
            {clock}
          </time>
        ) : null}
        <ChevronIcon open={open} direction="down" />
      </button>
      {onOpenBoard !== undefined ? (
        <button
          type="button"
          className={cx(
            primitives['pill'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['boardShortcut'],
          )}
          onClick={onOpenBoard}
        >
          {boardLabel}
        </button>
      ) : null}
    </>
  )

  const rawFooter =
    parsed !== null ? (
      <>
        <Block className={cx(primitives['row'], css['footer'])}>
          <button
            type="button"
            className={cx(primitives['focusRing'], css['rawToggle'])}
            data-testid={`${testIdPrefix}-raw-toggle`}
            aria-expanded={showRaw}
            onClick={() => setShowRaw((prev) => !prev)}
          >
            {showRaw ? hideRawLabel : showRawLabel}
          </button>
        </Block>
        {showRaw ? (
          isPhrasing ? (
            <span className={css['rawBody']}>{parsed.raw}</span>
          ) : (
            <pre className={css['rawBody']}>{parsed.raw}</pre>
          )
        ) : null}
      </>
    ) : null

  const itemsBody =
    parsed !== null && hasParsedItems ? (
      <>
        <Block className={cx(primitives['col'], primitives['minW0'], css['itemsList'])}>
          {parsed.items.map((item, idx) => (
            <Block
              key={`${String(item.seq)}-${item.agent}-${String(idx)}`}
              className={cx(primitives['col'], primitives['minW0'], css['item'])}
            >
              <Block className={cx(primitives['rowWrap'], css['itemMeta'])}>
                <span
                  className={primitives['dot']}
                  style={{ backgroundColor: colorForBoardAgent(item.agent) }}
                  aria-hidden="true"
                />
                <span className={cx(primitives['mono'], css['itemAuthor'])}>
                  {`@${item.agent}`}
                </span>
                {item.seq > 0 ? (
                  <span
                    className={cx(primitives['mono'], primitives['tabular'], css['itemSeq'])}
                  >{`#${String(item.seq)}`}</span>
                ) : null}
                {item.channel !== 'main' ? (
                  <span className={cx(primitives['pill'], css['itemChannel'])}>
                    {`#${item.channel}`}
                  </span>
                ) : null}
                {item.statusTag !== null ? <BoardStatusTag tag={item.statusTag} /> : null}
              </Block>
              <Block className={cx(primitives['col'], primitives['minW0'], css['itemBody'])}>
                {renderBoardMarkdown(item.body, { asPhrasing: isPhrasing })}
              </Block>
            </Block>
          ))}
        </Block>
        {rawFooter}
      </>
    ) : parsed !== null ? (
      <>
        <span className={css['headerFallback']}>{parsed.header}</span>
        {rawFooter}
      </>
    ) : null

  if (isPhrasing) {
    return (
      <span
        data-testid={`${testIdPrefix}-card`}
        data-surface="phrasing"
        data-open={open ? 'true' : 'false'}
        className={cx(
          tokensCss['swarmTokens'],
          primitives['col'],
          primitives['minW0'],
          css['wrap'],
        )}
      >
        <span className={cx(primitives['row'], primitives['minW0'], css['headerRow'])}>
          {headerControls}
        </span>
        {open ? (
          <span
            id={bodyId}
            className={cx(primitives['col'], primitives['minW0'], css['parsedPanel'])}
            data-testid={`${testIdPrefix}-parsed`}
          >
            {itemsBody}
          </span>
        ) : null}
      </span>
    )
  }

  return (
    <section
      className={cx(tokensCss['swarmTokens'], primitives['col'], primitives['minW0'], css['wrap'])}
      data-testid={`${testIdPrefix}-row`}
      data-surface="block"
      data-open={open ? 'true' : 'false'}
    >
      <div className={cx(primitives['row'], primitives['minW0'], css['headerRow'])}>
        {headerControls}
      </div>
      {open && parsed !== null ? (
        <div
          id={bodyId}
          className={cx(primitives['col'], primitives['minW0'], css['parsedPanel'])}
          data-testid={`${testIdPrefix}-parsed`}
        >
          {itemsBody}
        </div>
      ) : open && rawBodyText.length > 0 ? (
        <pre id={bodyId} className={css['rawBody']}>
          {rawBodyText}
        </pre>
      ) : null}
    </section>
  )
}
