import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE } from '@shared'
import * as clientPlugin from '@client'
import { SwarmCommandCard } from '@client/ui'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin, type FakeConfigFormsService } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

function createFakeConfigForms(initialValue?: Record<string, unknown>) {
  const listeners = new Set<() => void>()
  let snapshot: Record<string, unknown> = {
    status: 'ready',
    value: initialValue ?? {
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    },
    base: {
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    },
    user: undefined,
    revision: 1,
    writable: true,
  }
  const unsubscribeSpy = vi.fn()
  const mutate = vi.fn(async () => true)

  const form = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        unsubscribeSpy()
        listeners.delete(listener)
      }
    },
    mutate,
  }

  const service: FakeConfigFormsService = {
    get: vi.fn((entryId: string) => (entryId === 'swarmbeat' ? form : undefined)),
  }

  return {
    service,
    form,
    mutate,
    unsubscribeSpy,
    setSnapshot(next: Record<string, unknown>) {
      snapshot = next
      for (const listener of [...listeners]) {
        listener()
      }
    },
    listenerCount: () => listeners.size,
  }
}

function getSettingsOverlaySlot(harness: ReturnType<typeof applyClientPlugin>) {
  return harness.registeredSlots.find(
    ({ descriptor }) =>
      descriptor.name === 'conversation.input.overlay' && descriptor.id === 'swarmbeat-settings',
  )
}

describe('Settings Popover command correlation, slot, and lifecycle', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps clientInject unchanged and mounts cleanly when configForms is absent', () => {
    expect(clientPlugin.inject).toEqual(['slots', 'locale'])
    const harness = applyClientPlugin()
    try {
      const slot = getSettingsOverlaySlot(harness)
      expect(slot).toBeDefined()
      const { container } = render(
        createElement(slot!.component, {
          sessionId: 'sess-1',
          t: createClientTranslator('en'),
        }),
      )
      expect(container.firstChild).toBeNull()

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      const dialog = screen.getByRole('dialog')
      expect(dialog).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    } finally {
      harness.disposeEffects()
    }
  })

  it('opens only on matching swarmit success command/executed for target session and isolates sessions', () => {
    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      const t = createClientTranslator('en')

      const view = render(createElement(slot.component, { sessionId: 'sess-a', t }))
      expect(screen.queryByRole('dialog')).toBeNull()

      act(() => {
        harness.emitCommandExecuted('sess-a', 'swarmit', { kind: 'success', text: 'Activated' })
        harness.emitCommandExecuted('sess-a', 'swarmit', {
          kind: 'success',
          text: 'Swarm session "sess-a" activated.',
        })
        harness.emitCommandExecuted('sess-a', 'beat', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
        harness.emitCommandExecuted('sess-a', 'help', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
        harness.emitCommandExecuted('sess-a', 'swarmit', {
          kind: 'error',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      expect(screen.queryByRole('dialog')).toBeNull()

      act(() => {
        harness.emitCommandExecuted('sess-a', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      expect(screen.getByRole('dialog')).toBeInTheDocument()

      view.rerender(createElement(slot.component, { sessionId: 'sess-b', t }))
      expect(screen.queryByRole('dialog')).toBeNull()

      view.rerender(createElement(slot.component, { sessionId: 'sess-a', t }))
      expect(screen.getByRole('dialog')).toBeInTheDocument()
    } finally {
      harness.disposeEffects()
    }
  })

  it('keeps success command cards hidden, renders failed command cards, and leaves slash menu icons intact', async () => {
    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })
    const overlay = document.createElement('div')
    overlay.setAttribute('data-composer-overlay', '')
    document.body.append(overlay)
    const slotHost = overlay.appendChild(document.createElement('div'))

    try {
      const t = createClientTranslator('en')
      const overlayEntries = harness.registeredSlots.filter(
        ({ descriptor }) => descriptor.name === 'conversation.input.overlay',
      )

      render(
        <div>
          <SwarmCommandCard
            node={{
              args: ' settings',
              outcome: { kind: 'success', text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE },
            }}
            t={t}
          />
          <SwarmCommandCard
            node={{
              args: ' settings',
              outcome: { kind: 'error', text: 'Only root sessions can run /swarmit settings.' },
            }}
            t={t}
          />
        </div>,
      )
      const cards = screen.getAllByTestId('swarm-command-card')
      expect(cards).toHaveLength(1)
      expect(cards[0]).toHaveAttribute('data-state', 'error')

      const overlayRender = render(
        <div>
          {overlayEntries.map((entry, idx) =>
            createElement(entry.component, { key: idx, sessionId: 'sess-1', t }),
          )}
        </div>,
        { container: slotHost },
      )
      overlay.insertAdjacentHTML(
        'afterbegin',
        `<div data-trigger-menu>
          <div role="listbox" aria-label="Suggestions">
            <button id="dsh-slash-option-command-0" role="option" aria-selected="true">
              <span>swarmit</span><span>Command</span>
            </button>
            <button id="dsh-slash-option-command-1" role="option" aria-selected="false">
              <span>beat</span><span>Command</span>
            </button>
          </div>
        </div>`,
      )

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      const dialog = within(overlay).getByRole('dialog')
      expect(dialog.querySelector('[data-trigger-menu]')).toBeNull()
      expect(dialog.querySelector('[role="option"][id^="dsh-slash-option-command-"]')).toBeNull()
      await waitFor(() => {
        expect(overlay.querySelectorAll('[data-trigger-menu] svg')).toHaveLength(2)
      })

      overlayRender.unmount()
    } finally {
      overlay.remove()
      harness.disposeEffects()
    }
  })

  it('disposes command/executed listener and configForms subscription cleanly on plugin unload', () => {
    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })
    expect(fake.listenerCount()).toBe(1)

    const slot = getSettingsOverlaySlot(harness)!
    render(createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }))

    harness.disposeEffects()
    expect(fake.unsubscribeSpy).toHaveBeenCalledTimes(1)
    expect(fake.listenerCount()).toBe(0)

    act(() => {
      harness.emitCommandExecuted('sess-1', 'swarmit', {
        kind: 'success',
        text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
      })
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders all six fields with timing cues and localizes cleanly in English and Chinese', () => {
    const fake = createFakeConfigForms({
      enabled: true,
      dataDir: '/tmp/swarm-boards',
      maxLiveWorkers: 12,
      defaultWorkspaceMode: 'share',
      channels: false,
      variant: 'sizing',
    })
    const harness = applyClientPlugin({ configForms: fake.service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      const { rerender } = render(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
      )

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      const dialog = screen.getByRole('dialog', { name: 'SwarmBeat Settings' })
      expect(within(dialog).getByText('Live-applied')).toBeInTheDocument()
      expect(within(dialog).getByText('Activation-scoped')).toBeInTheDocument()
      expect(within(dialog).getByText(/1–32 \(default 8\)/)).toBeInTheDocument()
      expect(within(dialog).getByRole('switch', { name: 'Enable SwarmBeat' })).toHaveAttribute(
        'aria-checked',
        'true',
      )
      expect(within(dialog).getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(12)
      expect(
        within(
          within(dialog).getByRole('radiogroup', { name: 'Default workspace mode' }),
        ).getByRole('radio', { name: 'share' }),
      ).toBeChecked()
      expect(within(dialog).getByRole('textbox', { name: 'Board data directory' })).toHaveValue(
        '/tmp/swarm-boards',
      )
      expect(within(dialog).getByRole('switch', { name: 'Board channels' })).toHaveAttribute(
        'aria-checked',
        'false',
      )
      expect(
        within(within(dialog).getByRole('radiogroup', { name: 'Prompt variant' })).getByRole(
          'radio',
          { name: 'sizing' },
        ),
      ).toBeChecked()

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('zh') }),
      )
      const zhDialog = screen.getByRole('dialog', { name: 'SwarmBeat 设置' })
      expect(within(zhDialog).getByText('即时生效')).toBeInTheDocument()
      expect(within(zhDialog).getByText('激活时锁定')).toBeInTheDocument()
      expect(within(zhDialog).getByText(/范围 1–32（默认 8）/)).toBeInTheDocument()
      expect(within(zhDialog).getByRole('switch', { name: '启用 SwarmBeat' })).toHaveAttribute(
        'aria-checked',
        'true',
      )
      expect(within(zhDialog).getByRole('spinbutton', { name: '最大并行工作者数' })).toHaveValue(12)
      expect(within(zhDialog).getByRole('textbox', { name: '消息板数据目录' })).toHaveValue(
        '/tmp/swarm-boards',
      )
      expect(within(zhDialog).getByRole('switch', { name: '消息板频道' })).toHaveAttribute(
        'aria-checked',
        'false',
      )
      expect(within(zhDialog).getByRole('button', { name: '保存' })).toBeDisabled()
      expect(within(zhDialog).getByRole('button', { name: '取消' })).toBeEnabled()
    } finally {
      harness.disposeEffects()
    }
  })

  it('keeps edits local until Save, disables controls while saving, submits one atomic mutation with trimmed dataDir, and closes on true', async () => {
    const user = userEvent.setup()
    let resolveMutate!: (accepted: boolean) => void
    const fake = createFakeConfigForms({
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })
    fake.mutate.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveMutate = resolve
        }),
    )

    const harness = applyClientPlugin({ configForms: fake.service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      render(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
      )

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      const saveButton = screen.getByRole('button', { name: 'Save' })
      expect(saveButton).toBeDisabled()

      await user.click(screen.getByRole('switch', { name: 'Enable SwarmBeat' }))
      const maxWorkers = screen.getByRole('spinbutton', { name: 'Max live workers' })
      await user.clear(maxWorkers)
      await user.type(maxWorkers, '16')
      await user.click(screen.getByRole('radio', { name: 'branch' }))
      const dataDir = screen.getByRole('textbox', { name: 'Board data directory' })
      await user.clear(dataDir)
      await user.type(dataDir, '  /var/swarm  ')
      await user.click(screen.getByRole('switch', { name: 'Board channels' }))
      await user.click(screen.getByRole('radio', { name: 'coordination' }))

      expect(fake.mutate).not.toHaveBeenCalled()
      expect(saveButton).toBeEnabled()

      await user.click(saveButton)
      expect(fake.mutate).toHaveBeenCalledTimes(1)
      expect(fake.mutate).toHaveBeenCalledWith(
        [
          { op: 'set', path: ['enabled'], value: false },
          { op: 'set', path: ['maxLiveWorkers'], value: 16 },
          { op: 'set', path: ['defaultWorkspaceMode'], value: 'branch' },
          { op: 'set', path: ['dataDir'], value: '/var/swarm' },
          { op: 'set', path: ['channels'], value: false },
          { op: 'set', path: ['variant'], value: 'coordination' },
        ],
        1,
      )

      expect(screen.getByRole('switch', { name: 'Enable SwarmBeat' })).toBeDisabled()
      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toBeDisabled()
      expect(screen.getByRole('radio', { name: 'branch' })).toBeDisabled()
      expect(screen.getByRole('textbox', { name: 'Board data directory' })).toBeDisabled()
      expect(screen.getByRole('switch', { name: 'Board channels' })).toBeDisabled()
      expect(screen.getByRole('radio', { name: 'coordination' })).toBeDisabled()
      expect(screen.getByRole('button', { name: /Saving/ })).toBeDisabled()

      await act(async () => {
        resolveMutate(true)
      })
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      harness.disposeEffects()
    }
  })

  it('moves focus into the popover on open, refocuses on repeat open, and restores focus on Save, Cancel, and Escape', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })

    const composerCard = document.createElement('div')
    composerCard.setAttribute('data-composer-card', '')
    const overlayAnchor = document.createElement('div')
    overlayAnchor.setAttribute('data-composer-overlay', '')
    const composerInput = document.createElement('textarea')
    composerInput.setAttribute('aria-label', 'Composer input')
    composerCard.append(overlayAnchor, composerInput)
    document.body.append(composerCard)

    try {
      const slot = getSettingsOverlaySlot(harness)!
      render(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
        { container: overlayAnchor },
      )

      composerInput.focus()
      expect(document.activeElement).toBe(composerInput)

      await act(async () => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      const enabledSwitch = screen.getByRole('switch', { name: 'Enable SwarmBeat' })
      expect(document.activeElement).toBe(enabledSwitch)

      const dataDirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      await user.clear(dataDirInput)
      await user.type(dataDirInput, '/tmp/discard-me')
      expect(document.activeElement).toBe(dataDirInput)

      await act(async () => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      expect(document.activeElement).toBe(enabledSwitch)
      expect(dataDirInput).toHaveValue('/tmp/discard-me')

      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(composerInput)
      expect(fake.mutate).not.toHaveBeenCalled()

      await act(async () => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      const reopenedDir = screen.getByRole('textbox', { name: 'Board data directory' })
      expect(reopenedDir).toHaveValue('.swarm-data')

      await user.clear(reopenedDir)
      await user.type(reopenedDir, '/tmp/escape-discard')
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(composerInput)
      expect(fake.mutate).not.toHaveBeenCalled()

      composerInput.blur()
      await act(async () => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      await user.click(screen.getByRole('switch', { name: 'Enable SwarmBeat' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })
      expect(document.activeElement).toBe(composerInput)
    } finally {
      composerCard.remove()
      harness.disposeEffects()
    }
  })

  it('dismisses on outside pointer click and restores focus only if focus remained inside the popover', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })

    const composerCard = document.createElement('div')
    composerCard.setAttribute('data-composer-card', '')
    const overlayAnchor = document.createElement('div')
    overlayAnchor.setAttribute('data-composer-overlay', '')
    const composerInput = document.createElement('textarea')
    const outsideDiv = document.createElement('div')
    outsideDiv.textContent = 'Outside area'
    const outsideButton = document.createElement('button')
    outsideButton.type = 'button'
    outsideButton.textContent = 'Outside action'
    composerCard.append(overlayAnchor, composerInput)
    document.body.append(composerCard, outsideDiv, outsideButton)

    try {
      const slot = getSettingsOverlaySlot(harness)!
      render(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
        { container: overlayAnchor },
      )

      composerInput.focus()
      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      const dirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      await user.clear(dirInput)
      await user.type(dirInput, '/tmp/outside-discard')

      await user.click(outsideDiv)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(composerInput)
      expect(fake.mutate).not.toHaveBeenCalled()

      composerInput.focus()
      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      outsideButton.focus()
      expect(document.activeElement).toBe(outsideButton)

      fireEvent.pointerDown(outsideDiv)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(outsideButton)
    } finally {
      composerCard.remove()
      outsideDiv.remove()
      outsideButton.remove()
      harness.disposeEffects()
    }
  })

  it('uses non-fixed absolute positioning and passes axe-core checks across open and read-only states', async () => {
    const cssSource = readFileSync(
      resolve(process.cwd(), 'src/client/features/session/SwarmSettingsPopover.module.css'),
      'utf8',
    )
    expect(cssSource).toMatch(/\.popover\s*\{[^}]*position:\s*absolute;/s)
    expect(cssSource).not.toMatch(/position:\s*fixed/i)

    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      const { container, rerender } = render(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
      )

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      await expectNoA11yViolations(container)

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('zh') }),
      )
      await expectNoA11yViolations(container)

      act(() => {
        fake.setSnapshot({
          status: 'ready',
          value: {
            enabled: true,
            dataDir: '.swarm-data',
            maxLiveWorkers: 8,
            defaultWorkspaceMode: 'inherit',
            channels: true,
            variant: 'base',
          },
          base: undefined,
          user: undefined,
          revision: 2,
          writable: false,
        })
      })
      expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
      expect(screen.getByRole('button', { name: '取消' })).toBeEnabled()
      await expectNoA11yViolations(container)
    } finally {
      harness.disposeEffects()
    }
  })

  it('captures contenteditable ancestor, ignores whitespace-only dataDir padding, and handles detached focus targets safely', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })

    const composerCard = document.createElement('div')
    composerCard.setAttribute('data-composer-card', '')
    const overlayAnchor = document.createElement('div')
    overlayAnchor.setAttribute('data-composer-overlay', '')
    const editableHost = document.createElement('div')
    editableHost.setAttribute('contenteditable', 'true')
    editableHost.tabIndex = 0
    const paragraph = document.createElement('p')
    paragraph.tabIndex = 0
    editableHost.append(paragraph)
    composerCard.append(overlayAnchor, editableHost)
    document.body.append(composerCard)

    try {
      const slot = getSettingsOverlaySlot(harness)!
      render(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
        { container: overlayAnchor },
      )

      paragraph.focus()
      await act(async () => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      const dataDirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      await user.clear(dataDirInput)
      await user.type(dataDirInput, '  .swarm-data  ')
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(editableHost)

      editableHost.focus()
      await act(async () => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      editableHost.remove()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      composerCard.remove()
      harness.disposeEffects()
    }
  })
})
