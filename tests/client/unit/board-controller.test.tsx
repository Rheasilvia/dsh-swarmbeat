import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BoardViewProvider,
  useBoardActions,
  useBoardState,
} from '@client/features/board/BoardViewContext'
import {
  boardViewReducer,
  INITIAL_BOARD_VIEW_STATE,
  isQuickFilterEqual,
} from '@client/features/board/board-view-reducer'
import { useBoardController } from '@client/features/board/useBoardController'
import { createStaticBoardSyncState } from '@client/sync'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'

describe('boardViewReducer and BoardViewContext controller', () => {
  afterEach(() => {
    cleanup()
  })

  it('keeps BoardActionsContext identity stable across searchQuery updates and guards outside-provider usage', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const rawSync = createStaticBoardSyncState({
      snapshot: fixture.snapshot,
      messages: fixture.messages,
      graph: fixture.graph,
      overview: fixture.overview,
    })
    if (rawSync.status !== 'ready') {
      throw new Error('Expected ready sync state')
    }
    const readySync = rawSync

    const recordedActions: Array<ReturnType<typeof useBoardActions>> = []

    function SearchProbe() {
      const state = useBoardState()
      const actions = useBoardActions()
      recordedActions.push(actions)
      return (
        <input
          aria-label="probe-search"
          value={state.searchQuery}
          onChange={(event) => actions.setSearchQuery(event.target.value)}
        />
      )
    }

    function ControllerHarness() {
      const controller = useBoardController({
        syncState: readySync,
        initialTab: 'board',
      })
      return (
        <BoardViewProvider state={controller.state} actions={controller.actions}>
          <SearchProbe />
        </BoardViewProvider>
      )
    }

    render(<ControllerHarness />)
    expect(recordedActions.length).toBeGreaterThanOrEqual(1)
    const initialActions = recordedActions[0]

    await user.type(screen.getByLabelText('probe-search'), 'schema')
    expect(recordedActions.length).toBeGreaterThan(1)
    for (const actionsSnapshot of recordedActions) {
      expect(actionsSnapshot).toBe(initialActions)
    }

    expect(() => render(<SearchProbe />)).toThrow(/BoardViewProvider/)

    function ActionsOnlyProbe() {
      useBoardActions()
      return null
    }
    expect(() => render(<ActionsOnlyProbe />)).toThrow(/BoardViewProvider/)
  })

  it('reduces board view commands purely without DOM', () => {
    expect(
      isQuickFilterEqual({ kind: 'agent', agent: 'Alice' }, { kind: 'agent', agent: 'alice' }),
    ).toBe(true)

    const toggledOn = boardViewReducer(INITIAL_BOARD_VIEW_STATE, {
      type: 'toggleQuickFilter',
      quick: { kind: 'milestones' },
    })
    expect(toggledOn.quickFilter).toEqual({ kind: 'milestones' })

    const toggledOff = boardViewReducer(toggledOn, {
      type: 'toggleQuickFilter',
      quick: { kind: 'milestones' },
    })
    expect(toggledOff.quickFilter).toEqual({ kind: 'all' })

    const jumped = boardViewReducer(
      { ...toggledOn, channelFilter: 'backend', searchQuery: 'api' },
      { type: 'jumpSeq', seq: 7 },
    )
    expect(jumped).toMatchObject({
      channelFilter: '__all__',
      quickFilter: { kind: 'all' },
      searchQuery: '',
      highlightedSeq: 7,
    })

    const searched = boardViewReducer(jumped, { type: 'setSearchQuery', query: 'bug' })
    expect(searched.highlightedSeq).toBeNull()
    expect(searched.searchQuery).toBe('bug')

    const filteredAgent = boardViewReducer(
      { ...jumped, channelFilter: 'backend', searchQuery: 'x' },
      { type: 'filterAgent', agent: 'Alice' },
    )
    expect(filteredAgent).toMatchObject({
      channelFilter: '__all__',
      quickFilter: { kind: 'agent', agent: 'Alice' },
      searchQuery: '',
      highlightedSeq: null,
    })
  })
})
