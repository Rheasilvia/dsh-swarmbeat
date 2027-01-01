import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement, StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmProjectionSnapshot } from '@shared'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

const receipt = { kind: 'success', text: 'Sent #15 to @doc-worker.' }
const address = 'dsh-resource://subagentchat/session/doc-id?parent=root&mode=continuable'
const base = SWARM_SCENARIO_FIXTURES.default.snapshot
const worker = {
  ...base.members.find((member) => member.role === 'worker')!,
  name: 'doc-worker',
  dsh_session_id: 'doc-id',
}

function sessionList(mainView = 1, overrides: Partial<SwarmProjectionSnapshot> = {}) {
  const snapshot: SwarmProjectionSnapshot = {
    ...base,
    swarmId: 'root',
    head: 14,
    members: [worker],
    finished: false,
    ...overrides,
  }
  return {
    byId: { root: { formatStatus: 'current' as const, retainedBy: { mainView } } },
    projectionsBySession: {
      root: {
        values: {
          agySwarm: snapshot,
          subagentCatalog: [{ id: 'doc-id', mode: 'continuable' }],
        },
      },
    },
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function setup(runtimeVersion = '0.4.0-rc.2') {
  let list = sessionList()
  const harness = applyClientPlugin({ getSessionList: () => list, runtimeVersion })
  const command = harness.registeredSlots.find(
    ({ descriptor }) =>
      descriptor.name === 'conversation.chat.commandview' && descriptor.key === 'tell',
  )
  return {
    ...harness,
    setList: (next: typeof list) => {
      list = next
      harness.notifySessionList()
    },
    view: (args: string | null, outcome: typeof receipt | null, locale: 'en' | 'zh' = 'en') => {
      expect(command).toBeDefined()
      return createElement(
        StrictMode,
        {},
        createElement(command!.component, {
          ...command!.descriptor.inject?.(),
          sessionId: 'root',
          node: { name: 'tell', args, outcome },
          useSessions: <T,>(select: (state: typeof list) => T) => select(list),
          t: createClientTranslator(locale),
        }),
      )
    },
  }
}

describe('/tell in root Chat', () => {
  it('uses the submitting root when another session has inherited the same catalog', async () => {
    const harness = setup()
    const user = userEvent.setup()
    const list = sessionList()
    const projectionsBySession = {
      fork: { values: { subagentCatalog: [{ id: 'doc-id', mode: 'one-shot' }] } },
      ...list.projectionsBySession,
    }
    try {
      harness.setList({ ...list, projectionsBySession })
      harness.emitCommandExecuted('root', 'tell', receipt)
      render(harness.view(' doc-worker send', receipt))
      await user.click(screen.getByRole('button', { name: /@doc-worker/ }))
      expect(harness.openedResources).toEqual([address, address])
    } finally {
      harness.disposeEffects()
    }
  })

  it('keeps the plaintext and receipt across replay without navigating until clicked', async () => {
    const user = userEvent.setup()
    const request = vi.fn().mockResolvedValue({ ok: false })
    vi.stubGlobal('fetch', request)
    const harness = setup()
    const body = '唤醒等待\n  <b>stay plain</b>   @verifier'
    try {
      const view = render(harness.view(' doc-worker ' + body, receipt))
      expect(screen.getByText('You')).toBeVisible()
      expect(screen.getByText(body, { normalizer: (text) => text })).toBeVisible()
      expect(screen.getByText('#15')).toBeVisible()
      expect(screen.queryByText(receipt.text)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /@doc-worker/ })).toBeEnabled()
      await expectNoA11yViolations(view.container)
      view.unmount()
      render(harness.view(' @doc-worker ' + body, receipt, 'zh'))
      expect(screen.getByText('你')).toBeVisible()
      expect(screen.getByText(body, { normalizer: (text) => text })).toBeVisible()
      expect(harness.openedResources).toEqual([])
      await user.tab()
      expect(screen.getByRole('button', { name: /@doc-worker/ })).toHaveFocus()
      await user.keyboard('{Enter}')
      expect(harness.openedResources).toEqual([address])
      expect(request).not.toHaveBeenCalled()
    } finally {
      harness.disposeEffects()
    }
  })

  it('keeps an offline receipt readable without switching to another worker or requesting data', async () => {
    const request = vi.fn().mockResolvedValue({ ok: false })
    vi.stubGlobal('fetch', request)
    const harness = setup()
    try {
      harness.setList(sessionList(1, { members: [{ ...worker, name: 'doc-worker-2' }] }))
      render(harness.view(' doc-worker offline', receipt))
      expect(screen.getByText('offline')).toBeVisible()
      expect(screen.getByText('#15')).toBeVisible()
      expect(screen.queryByRole('button')).toBeNull()
      harness.emitCommandExecuted('root', 'tell', receipt)
      await Promise.resolve()
      expect(harness.openedResources).toEqual([])
      expect(request).not.toHaveBeenCalled()
    } finally {
      harness.disposeEffects()
    }
  })

  it('preserves running, failed and unrecognized command records without false navigation', () => {
    const harness = setup()
    try {
      const view = render(harness.view(' @doc-worker check', null))
      expect(screen.getByText('check')).toBeVisible()
      expect(screen.getByText(/Sending/)).toBeVisible()
      expect(screen.queryByRole('button')).toBeNull()
      view.rerender(harness.view(' doc-worker check', { kind: 'error', text: 'Worker paused' }))
      expect(screen.getByText('Send failed')).toBeVisible()
      expect(screen.getByText('Worker paused')).toBeVisible()
      expect(screen.getByText('check')).toBeVisible()
      expect(screen.queryByRole('button')).toBeNull()
      view.rerender(harness.view(' doc-worker check', { kind: 'success', text: 'Other format' }))
      expect(screen.getByText('Other format')).toBeVisible()
      expect(screen.queryByRole('button')).toBeNull()
      view.rerender(harness.view(' verifier check', receipt))
      expect(screen.getByText('@verifier')).toBeVisible()
      expect(screen.queryByRole('button')).toBeNull()
      expect(screen.queryByText('#15')).toBeNull()
      view.rerender(harness.view(null, { kind: 'error', text: 'Usage error' }))
      expect(screen.getByText('/tell')).toBeVisible()
      expect(screen.getByText('Usage error')).toBeVisible()
      expect(harness.openedResources).toEqual([])
    } finally {
      harness.disposeEffects()
    }
  })

  it.each(['0.3.0-rc.5', '0.4.0-rc.2'])(
    'opens each successful live receipt once on DSH %s',
    (version) => {
      const harness = setup(version)
      try {
        harness.emitCommandExecuted('root', 'tell', receipt)
        harness.emitCommandExecuted('root', 'tell', { ...receipt })
        expect(harness.openedResources).toEqual([address])
        harness.emitCommandExecuted('root', 'tell', {
          kind: 'success',
          text: 'Sent #16 to @doc-worker.',
        })
        expect(harness.openedResources).toEqual([address, address])
      } finally {
        harness.disposeEffects()
      }
    },
  )

  it('ignores switched sessions, blocked targets, other commands, errors and unknown receipts', () => {
    const harness = setup()
    try {
      harness.emitCommandExecuted('root', 'swarmit', receipt)
      harness.emitCommandExecuted('root', 'tell', { ...receipt, kind: 'error' })
      harness.emitCommandExecuted('root', 'tell', { ...receipt, text: 'Sent #10 to @doc.' })
      harness.emitCommandExecuted('root', 'tell', {
        ...receipt,
        text: 'Unexpected ' + receipt.text,
      })
      harness.emitCommandExecuted('other', 'tell', receipt)
      harness.setList(sessionList(0))
      harness.emitCommandExecuted('root', 'tell', { ...receipt, text: 'Sent #11 to @doc-worker.' })
      harness.setList(sessionList(1, { members: [{ ...worker, killed: true }] }))
      harness.emitCommandExecuted('root', 'tell', { ...receipt, text: 'Sent #12 to @doc-worker.' })
      harness.setList(sessionList(1, { swarmId: 'other' }))
      harness.emitCommandExecuted('root', 'tell', { ...receipt, text: 'Sent #13 to @doc-worker.' })
      harness.setList(sessionList())
      expect(harness.openedResources).toEqual([])
      harness.emitCommandExecuted('root', 'tell', receipt)
      expect(harness.openedResources).toEqual([address])
    } finally {
      harness.disposeEffects()
    }
  })
})
