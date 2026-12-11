import { describe, expect, it } from 'vitest'
import {
  colorForBoardAgent,
  extractLeadingBoardStatusTag,
  isStrictLegacyBoardWakeEnvelope,
  parseBoardWakePayload,
} from '@client/domain/board-wake-parser'

describe('board wake parser & helpers', () => {
  it('extracts leading [done] and [checkpoint] status tags while preserving @mentions', () => {
    expect(extractLeadingBoardStatusTag('@coordinator [done] greet.mjs created')).toEqual({
      statusTag: '[done]',
      body: '@coordinator greet.mjs created',
    })
    expect(extractLeadingBoardStatusTag('[checkpoint]\n- item 1')).toEqual({
      statusTag: '[checkpoint]',
      body: '- item 1',
    })
    expect(extractLeadingBoardStatusTag('Normal note with [done] later')).toEqual({
      statusTag: null,
      body: 'Normal note with [done] later',
    })
  })

  it('parses full WakeEngine envelopes and strips machine boilerplate', () => {
    const raw = [
      '[board] 2 messages from greet, verifier (#3–#4)',
      '(wake mode: mentions)',
      'trigger: #4',
      'You still get every message since your cursor; nothing is lost.',
      '',
      '**#3 @greet**: @coordinator [done] greet.mjs created.',
      'Command: `node -e "greet()"`',
      '',
      '**#4 @verifier** [#review]: [checkpoint] all assertions green',
      '',
      'Cursor: you have read up to #2. Use read_board{since:2} to page, then swarm_wait{since:<last seq you read>} when you are done.',
    ].join('\n')

    const parsed = parseBoardWakePayload(raw)
    expect(parsed).not.toBeNull()
    expect(parsed?.wakeMode).toBe('mentions')
    expect(parsed?.triggerSeq).toBe(4)
    expect(parsed?.cursorSeq).toBe(2)
    expect(parsed?.items).toEqual([
      {
        seq: 3,
        agent: 'greet',
        channel: 'main',
        statusTag: '[done]',
        body: '@coordinator greet.mjs created.\nCommand: `node -e "greet()"`',
        preview: '[done] @coordinator greet.mjs created. Command: `node -e "greet()"`',
      },
      {
        seq: 4,
        agent: 'verifier',
        channel: 'review',
        statusTag: '[checkpoint]',
        body: 'all assertions green',
        preview: '[checkpoint] all assertions green',
      },
    ])
    expect(parsed?.summary).toBe('2 updates \u00b7 @greet, @verifier (#3\u2013#4)')
    expect(isStrictLegacyBoardWakeEnvelope(raw)).toBe(true)
  })

  it('parses compact synthetic notices while rejecting casual [board] prose', () => {
    const compact = parseBoardWakePayload('[board] #2 @echo: [done] verified pass')
    expect(compact?.items[0]).toMatchObject({
      seq: 2,
      agent: 'echo',
      channel: 'main',
      statusTag: '[done]',
      body: 'verified pass',
    })

    expect(parseBoardWakePayload('[board] hello team, quick note')).toBeNull()
    expect(isStrictLegacyBoardWakeEnvelope('[board] hello team, quick note')).toBe(false)
    expect(colorForBoardAgent('system')).toBe('#d97706')
    expect(colorForBoardAgent('greet')).toBe(colorForBoardAgent('greet'))
  })
})
