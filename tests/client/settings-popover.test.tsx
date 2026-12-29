import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE } from '@shared'
import * as clientPlugin from '@client'
import {
  assignSwarmSettingsField,
  DEFAULT_SWARM_SETTINGS_VALUES,
  SwarmCommandCard,
  SwarmSettingsPopover,
  type SwarmSettingsPopoverProps,
} from '@client/ui'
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
      const view = render(
        createElement(slot!.component, {
          sessionId: 'sess-1',
          t: createClientTranslator('en'),
        }),
      )
      expect(view.container.firstChild).toBeNull()

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      const dialog = screen.getByRole('dialog')
      expect(dialog).toBeInTheDocument()
      expect(screen.getByText('Settings editor is unavailable on this host.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
      view.unmount()
    } finally {
      harness.disposeEffects()
    }

    const missingEntryHarness = applyClientPlugin({
      configForms: { get: () => undefined },
    })
    try {
      const slot = getSettingsOverlaySlot(missingEntryHarness)!
      render(
        createElement(slot.component, { sessionId: 'sess-2', t: createClientTranslator('en') }),
      )
      act(() => {
        missingEntryHarness.emitCommandExecuted('sess-2', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      expect(screen.getByText('Settings editor is unavailable on this host.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    } finally {
      missingEntryHarness.disposeEffects()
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
      const cardButtons = screen.getAllByRole('button', { name: /^Swarm Launch/ })
      expect(cardButtons).toHaveLength(1)
      expect(cardButtons[0]).toHaveTextContent('Swarm launch failed')
      expect(cardButtons[0]!.parentElement).toHaveAttribute('data-state', 'error')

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
      expect(within(dialog).queryByRole('listbox')).toBeNull()
      expect(within(dialog).queryByRole('option', { name: /swarmit|beat/i })).toBeNull()
      expect(dialog.textContent).toContain('/swarmit')
      expect(dialog.textContent).not.toContain('/beat')
      expect(createClientTranslator('zh')('settings.field.enabled.hint')).toContain('/swarmit')
      expect(createClientTranslator('zh')('settings.field.enabled.hint')).not.toContain('/beat')
      const menu = within(overlay).getByRole('listbox', { name: 'Suggestions' })
      await waitFor(() => {
        expect(menu.querySelectorAll('svg')).toHaveLength(1)
      })
      expect(
        within(menu)
          .getByRole('option', { name: /^beat\s*Command$/ })
          .querySelector('svg'),
      ).toBeNull()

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
        new Promise<boolean>((finish) => {
          resolveMutate = finish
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
      resolve(
        process.cwd(),
        'src/client/features/session/settings/SwarmSettingsPopover.module.css',
      ),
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

  it('restores focus to data-composer-input when opened while DSH submitting set contenteditable="false" and activeElement fell back to body', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })

    const composerCard = document.createElement('div')
    composerCard.setAttribute('data-composer-card', '')
    const overlayAnchor = document.createElement('div')
    overlayAnchor.setAttribute('data-composer-overlay', '')
    const composerInput = document.createElement('div')
    composerInput.setAttribute('data-composer-input', '')
    composerInput.setAttribute('role', 'textbox')
    composerInput.setAttribute('contenteditable', 'false')
    composerCard.append(overlayAnchor, composerInput)
    document.body.append(composerCard)

    try {
      const slot = getSettingsOverlaySlot(harness)!
      render(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
        { container: overlayAnchor },
      )

      expect(document.activeElement).toBe(document.body)
      await act(async () => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      composerInput.setAttribute('contenteditable', 'true')

      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(composerInput)

      composerInput.setAttribute('contenteditable', 'false')
      composerInput.blur()
      await act(async () => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      composerInput.setAttribute('contenteditable', 'true')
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

  it('validates blank dataDir and invalid maxLiveWorkers in English and Chinese and permits inclusive bounds 1 and 32', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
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

      const saveButton = screen.getByRole('button', { name: 'Save' })
      const dataDirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      const maxWorkersInput = screen.getByRole('spinbutton', { name: 'Max live workers' })

      await user.clear(dataDirInput)
      await user.type(dataDirInput, '   ')
      expect(dataDirInput).toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByText('Enter a non-empty directory path.')).toBeInTheDocument()
      expect(saveButton).toBeDisabled()

      await user.clear(dataDirInput)
      await user.type(dataDirInput, '.swarm-data')
      expect(dataDirInput).toHaveAttribute('aria-invalid', 'false')

      for (const invalidValue of ['', 'abc', '3.5', '0', '33']) {
        await user.clear(maxWorkersInput)
        if (invalidValue.length > 0) {
          await user.type(maxWorkersInput, invalidValue)
        }
        expect(maxWorkersInput).toHaveAttribute('aria-invalid', 'true')
        expect(screen.getByText('Enter a whole number from 1 to 32.')).toBeInTheDocument()
        expect(saveButton).toBeDisabled()
      }

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('zh') }),
      )
      expect(screen.getByText('请输入 1 到 32 之间的整数。')).toBeInTheDocument()
      await user.clear(screen.getByRole('textbox', { name: '消息板数据目录' }))
      expect(screen.getByText('请输入非空的目录路径。')).toBeInTheDocument()

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
      )
      await user.type(dataDirInput, '.swarm-data')
      await user.clear(maxWorkersInput)
      await user.type(maxWorkersInput, '1')
      expect(maxWorkersInput).toHaveAttribute('aria-invalid', 'false')
      expect(saveButton).toBeEnabled()

      await user.clear(maxWorkersInput)
      await user.type(maxWorkersInput, '32')
      expect(maxWorkersInput).toHaveAttribute('aria-invalid', 'false')
      expect(saveButton).toBeEnabled()
      await user.click(saveButton)
      expect(fake.mutate).toHaveBeenCalledWith(
        [{ op: 'set', path: ['maxLiveWorkers'], value: 32 }],
        1,
      )
    } finally {
      harness.disposeEffects()
    }
  })

  it('displays concise bilingual helper notices for dataDir, maxLiveWorkers, and auxiliary inherit behavior', () => {
    const fake = createFakeConfigForms()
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

      expect(
        screen.getByText(
          /Applies only to newly activated swarms; does not migrate existing boards on disk and sets where uncached historical boards are looked up\./,
        ),
      ).toBeInTheDocument()
      expect(screen.getByText(/Lowering keeps existing workers alive\./)).toBeInTheDocument()
      expect(screen.getByText(/Monitor and narrator stay on inherit\./)).toBeInTheDocument()

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('zh') }),
      )
      expect(
        screen.getByText(
          /仅对新激活的协作组生效；不会迁移磁盘上的已有消息板，并决定未缓存历史消息板的检索目录。/,
        ),
      ).toBeInTheDocument()
      expect(screen.getByText(/调低不会终止已启动的工作者。/)).toBeInTheDocument()
      expect(screen.getByText(/监控与播报成员始终保持 inherit。/)).toBeInTheDocument()
    } finally {
      harness.disposeEffects()
    }
  })

  it('populates base on Reset without mutating, leaves config untouched on Cancel, and emits unset only for overridden fields on Save', async () => {
    const user = userEvent.setup()
    const baseValues = {
      enabled: true,
      dataDir: '/bundle/swarm',
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'share',
      channels: false,
      variant: 'coordination',
    }
    const initialSnapshot = {
      status: 'ready',
      value: {
        ...baseValues,
        enabled: false,
        maxLiveWorkers: 12,
        dataDir: '/user/swarm',
      },
      base: baseValues,
      user: {
        enabled: false,
        maxLiveWorkers: 12,
        dataDir: '/user/swarm',
      },
      revision: 3,
      writable: true,
    }
    const fake = createFakeConfigForms()
    fake.setSnapshot(initialSnapshot)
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

      const resetButton = screen.getByRole('button', { name: 'Reset' })
      const saveButton = screen.getByRole('button', { name: 'Save' })
      expect(resetButton).toBeEnabled()
      expect(saveButton).toBeDisabled()

      await user.click(resetButton)
      expect(fake.mutate).not.toHaveBeenCalled()
      expect(screen.getByRole('switch', { name: 'Enable SwarmBeat' })).toHaveAttribute(
        'aria-checked',
        'true',
      )
      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(4)
      expect(screen.getByRole('textbox', { name: 'Board data directory' })).toHaveValue(
        '/bundle/swarm',
      )
      expect(screen.getByRole('radio', { name: 'share' })).toBeChecked()
      expect(screen.getByRole('switch', { name: 'Board channels' })).toHaveAttribute(
        'aria-checked',
        'false',
      )
      expect(screen.getByRole('radio', { name: 'coordination' })).toBeChecked()
      expect(saveButton).toBeEnabled()

      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(fake.mutate).not.toHaveBeenCalled()

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(12)

      await user.click(screen.getByRole('button', { name: 'Reset' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))
      expect(fake.mutate).toHaveBeenCalledTimes(1)
      expect(fake.mutate).toHaveBeenCalledWith(
        [
          { op: 'unset', path: ['enabled'] },
          { op: 'unset', path: ['maxLiveWorkers'] },
          { op: 'unset', path: ['dataDir'] },
        ],
        3,
      )
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })
    } finally {
      harness.disposeEffects()
    }
  })

  it('falls back to schema defaults for absent keys in base when Reset is clicked', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    fake.setSnapshot({
      status: 'ready',
      value: {
        enabled: false,
        dataDir: '/user/swarm',
        maxLiveWorkers: 12,
        defaultWorkspaceMode: 'inherit',
        channels: true,
        variant: 'base',
      },
      base: {
        maxLiveWorkers: 4,
      },
      user: {
        enabled: false,
        dataDir: '/user/swarm',
        maxLiveWorkers: 12,
      },
      revision: 2,
      writable: true,
    })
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

      await user.click(screen.getByRole('button', { name: 'Reset' }))
      expect(screen.getByRole('switch', { name: 'Enable SwarmBeat' })).toHaveAttribute(
        'aria-checked',
        'true',
      )
      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(4)
      expect(screen.getByRole('textbox', { name: 'Board data directory' })).toHaveValue(
        '.swarm-data',
      )

      await user.click(screen.getByRole('button', { name: 'Save' }))
      expect(fake.mutate).toHaveBeenCalledWith(
        [
          { op: 'unset', path: ['enabled'] },
          { op: 'unset', path: ['maxLiveWorkers'] },
          { op: 'unset', path: ['dataDir'] },
        ],
        2,
      )
    } finally {
      harness.disposeEffects()
    }
  })

  it('computes minimal set and unset ops when returning a user override to base, clearing a user override equal to base, and combining Reset with edits', async () => {
    const user = userEvent.setup()
    const baseValues = {
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    }
    const fake = createFakeConfigForms()
    fake.setSnapshot({
      status: 'ready',
      value: {
        ...baseValues,
        maxLiveWorkers: 16,
        dataDir: '/override-dir',
      },
      base: baseValues,
      user: {
        enabled: true,
        maxLiveWorkers: 16,
        dataDir: '/override-dir',
      },
      revision: 4,
      writable: true,
    })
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

      const maxWorkersInput = screen.getByRole('spinbutton', { name: 'Max live workers' })
      await user.clear(maxWorkersInput)
      await user.type(maxWorkersInput, '8')
      const dataDirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      await user.clear(dataDirInput)
      await user.type(dataDirInput, '  /next-dir  ')
      await user.click(screen.getByRole('button', { name: 'Save' }))

      expect(fake.mutate).toHaveBeenLastCalledWith(
        [
          { op: 'unset', path: ['maxLiveWorkers'] },
          { op: 'set', path: ['dataDir'], value: '/next-dir' },
        ],
        4,
      )
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })

      fake.mutate.mockClear()
      fake.setSnapshot({
        status: 'ready',
        value: baseValues,
        base: baseValues,
        user: { enabled: true },
        revision: 5,
        writable: true,
      })

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      const saveButton = screen.getByRole('button', { name: 'Save' })
      const resetButton = screen.getByRole('button', { name: 'Reset' })
      expect(saveButton).toBeDisabled()
      expect(resetButton).toBeEnabled()

      await user.click(resetButton)
      expect(saveButton).toBeEnabled()
      await user.click(saveButton)
      expect(fake.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['enabled'] }], 5)
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })

      fake.mutate.mockClear()
      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      await user.click(screen.getByRole('button', { name: 'Reset' }))
      await user.click(screen.getByRole('switch', { name: 'Board channels' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))
      expect(fake.mutate).toHaveBeenCalledWith(
        [
          { op: 'unset', path: ['enabled'] },
          { op: 'set', path: ['channels'], value: false },
        ],
        5,
      )
    } finally {
      harness.disposeEffects()
    }
  })

  it('enforces exact Save/Reset disabled states and blocks duplicate in-flight Save submissions', async () => {
    const user = userEvent.setup()
    let resolveMutate!: (accepted: boolean) => void
    const fake = createFakeConfigForms()
    fake.mutate.mockImplementationOnce(
      () =>
        new Promise<boolean>((finish) => {
          resolveMutate = finish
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
      const resetButton = screen.getByRole('button', { name: 'Reset' })
      expect(saveButton).toBeDisabled()
      expect(resetButton).toBeDisabled()

      const dataDirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      await user.clear(dataDirInput)
      expect(saveButton).toBeDisabled()
      expect(resetButton).toBeEnabled()

      await user.click(resetButton)
      expect(dataDirInput).toHaveValue('.swarm-data')
      expect(saveButton).toBeDisabled()
      expect(resetButton).toBeDisabled()

      await user.click(screen.getByRole('switch', { name: 'Enable SwarmBeat' }))
      expect(saveButton).toBeEnabled()
      expect(resetButton).toBeEnabled()

      await user.dblClick(saveButton)
      expect(fake.mutate).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('button', { name: /Saving/ })).toBeDisabled()
      expect(resetButton).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()

      await act(async () => {
        resolveMutate(true)
      })
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      harness.disposeEffects()
    }
  })

  it('syncs clean drafts to incoming ConfigForm updates, preserves dirty and pending-reset drafts, and sends baseline expectedRevision', async () => {
    const user = userEvent.setup()
    const baseValues = {
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    }
    const fake = createFakeConfigForms(baseValues)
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

      act(() => {
        fake.setSnapshot({
          status: 'ready',
          value: {
            ...baseValues,
            maxLiveWorkers: 16,
            dataDir: '/synced-from-dsh',
          },
          base: baseValues,
          user: {
            maxLiveWorkers: 16,
            dataDir: '/synced-from-dsh',
          },
          revision: 2,
          writable: true,
        })
      })

      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(16)
      expect(screen.getByRole('textbox', { name: 'Board data directory' })).toHaveValue(
        '/synced-from-dsh',
      )
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Reset' })).toBeEnabled()

      const dataDirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      await user.clear(dataDirInput)
      await user.type(dataDirInput, '/my-local-draft')

      act(() => {
        fake.setSnapshot({
          status: 'ready',
          value: {
            ...baseValues,
            maxLiveWorkers: 20,
            dataDir: '/other-tab',
          },
          base: baseValues,
          user: {
            maxLiveWorkers: 20,
            dataDir: '/other-tab',
          },
          revision: 3,
          writable: true,
        })
      })

      expect(dataDirInput).toHaveValue('/my-local-draft')
      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(16)

      await user.click(screen.getByRole('button', { name: 'Save' }))
      expect(fake.mutate).toHaveBeenCalledWith(
        [{ op: 'set', path: ['dataDir'], value: '/my-local-draft' }],
        2,
      )
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })

      fake.mutate.mockClear()
      fake.setSnapshot({
        status: 'ready',
        value: {
          ...baseValues,
          enabled: false,
        },
        base: baseValues,
        user: { enabled: false },
        revision: 10,
        writable: true,
      })

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      await user.click(screen.getByRole('button', { name: 'Reset' }))
      act(() => {
        fake.setSnapshot({
          status: 'ready',
          value: {
            ...baseValues,
            enabled: false,
            maxLiveWorkers: 24,
          },
          base: baseValues,
          user: { enabled: false, maxLiveWorkers: 24 },
          revision: 11,
          writable: true,
        })
      })

      expect(screen.getByRole('switch', { name: 'Enable SwarmBeat' })).toHaveAttribute(
        'aria-checked',
        'true',
      )
      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(8)

      await user.click(screen.getByRole('button', { name: 'Save' }))
      expect(fake.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['enabled'] }], 10)
    } finally {
      harness.disposeEffects()
    }
  })

  it('handles Save refusal (false) by clearing dirty/reset flags, syncing recovered snapshot, and keeping popover open with alert', async () => {
    const user = userEvent.setup()
    const baseValues = {
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    }
    const fake = createFakeConfigForms({
      ...baseValues,
      maxLiveWorkers: 12,
    })
    fake.setSnapshot({
      status: 'ready',
      value: { ...baseValues, maxLiveWorkers: 12 },
      base: baseValues,
      user: { maxLiveWorkers: 12 },
      revision: 1,
      writable: true,
    })
    fake.mutate.mockImplementationOnce(async () => {
      fake.setSnapshot({
        status: 'ready',
        value: { ...baseValues, maxLiveWorkers: 20, dataDir: '/recovered-dir' },
        base: baseValues,
        user: { maxLiveWorkers: 20, dataDir: '/recovered-dir' },
        revision: 4,
        writable: true,
      })
      return false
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

      await user.click(screen.getByRole('button', { name: 'Reset' }))
      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(8)

      await user.click(screen.getByRole('button', { name: 'Save' }))
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent(/CLI --patch|modified concurrently/)
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      expect(screen.getByRole('spinbutton', { name: 'Max live workers' })).toHaveValue(20)
      expect(screen.getByRole('textbox', { name: 'Board data directory' })).toHaveValue(
        '/recovered-dir',
      )
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('zh') }),
      )
      expect(screen.getByRole('alert')).toHaveTextContent(/--patch|并发修改/)

      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      harness.disposeEffects()
    }
  })

  it('handles Save transport rejection by preserving dirty draft for retry', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    fake.mutate.mockRejectedValueOnce(new Error('network timeout')).mockResolvedValueOnce(true)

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

      const dataDirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      await user.clear(dataDirInput)
      await user.type(dataDirInput, '/retry-dir')
      await user.click(screen.getByRole('button', { name: 'Save' }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent(/Failed to save settings/)
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      expect(dataDirInput).toHaveValue('/retry-dir')
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('zh') }),
      )
      expect(screen.getByRole('alert')).toHaveTextContent(/保存设置失败/)

      await user.click(screen.getByRole('button', { name: '保存' }))
      expect(fake.mutate).toHaveBeenNthCalledWith(
        2,
        [{ op: 'set', path: ['dataDir'], value: '/retry-dir' }],
        1,
      )
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull()
      })
    } finally {
      harness.disposeEffects()
    }
  })

  it('renders localized status notices and disables controls across loading, unavailable, and read-only states', () => {
    const fake = createFakeConfigForms()
    fake.setSnapshot({
      status: 'loading',
      value: undefined,
      base: undefined,
      user: undefined,
      revision: undefined,
      writable: false,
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

      const assertAllEditableControlsDisabled = (locale: 'en' | 'zh') => {
        const isEn = locale === 'en'
        expect(
          screen.getByRole('switch', { name: isEn ? 'Enable SwarmBeat' : '启用 SwarmBeat' }),
        ).toBeDisabled()
        expect(
          screen.getByRole('spinbutton', { name: isEn ? 'Max live workers' : '最大并行工作者数' }),
        ).toBeDisabled()
        for (const radio of screen.getAllByRole('radio')) {
          expect(radio).toBeDisabled()
        }
        expect(
          screen.getByRole('textbox', {
            name: isEn ? 'Board data directory' : '消息板数据目录',
          }),
        ).toBeDisabled()
        expect(
          screen.getByRole('switch', { name: isEn ? 'Board channels' : '消息板频道' }),
        ).toBeDisabled()
        expect(screen.getByRole('button', { name: isEn ? 'Save' : '保存' })).toBeDisabled()
        expect(screen.getByRole('button', { name: isEn ? 'Reset' : '重置' })).toBeDisabled()
        expect(screen.getByRole('button', { name: isEn ? 'Cancel' : '取消' })).toBeEnabled()
      }

      expect(screen.getByText('Loading settings…')).toBeInTheDocument()
      assertAllEditableControlsDisabled('en')
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('zh') }),
      )
      expect(screen.getByText('正在加载设置…')).toBeInTheDocument()
      assertAllEditableControlsDisabled('zh')

      act(() => {
        fake.setSnapshot({
          status: 'unavailable',
          value: undefined,
          base: undefined,
          user: undefined,
          revision: undefined,
          writable: false,
        })
      })
      expect(screen.getByText('当前宿主环境未提供设置编辑器。')).toBeInTheDocument()
      assertAllEditableControlsDisabled('zh')

      rerender(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
      )
      expect(screen.getByText('Settings editor is unavailable on this host.')).toBeInTheDocument()
      assertAllEditableControlsDisabled('en')

      act(() => {
        fake.setSnapshot({
          status: 'ready',
          value: {
            enabled: false,
            dataDir: '/readonly-dir',
            maxLiveWorkers: 16,
            defaultWorkspaceMode: 'branch',
            channels: false,
            variant: 'sizing',
          },
          base: undefined,
          user: { enabled: false },
          revision: 7,
          writable: false,
        })
      })
      expect(screen.getByText('Settings are read-only in this session.')).toBeInTheDocument()
      expect(screen.getByRole('textbox', { name: 'Board data directory' })).toHaveValue(
        '/readonly-dir',
      )
      assertAllEditableControlsDisabled('en')

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    } finally {
      harness.disposeEffects()
    }
  })

  it('passes axe-core checks across open, validation-error, save-refusal, loading, unavailable, and read-only states', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    fake.mutate.mockResolvedValueOnce(false)
    const harness = applyClientPlugin({ configForms: fake.service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      const { container } = render(
        createElement(slot.component, { sessionId: 'sess-1', t: createClientTranslator('en') }),
      )

      act(() => {
        harness.emitCommandExecuted('sess-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      await expectNoA11yViolations(container)

      const dataDirInput = screen.getByRole('textbox', { name: 'Board data directory' })
      const maxWorkersInput = screen.getByRole('spinbutton', { name: 'Max live workers' })
      await user.clear(dataDirInput)
      await user.clear(maxWorkersInput)
      await user.type(maxWorkersInput, '0')
      expect(screen.getByText('Enter a non-empty directory path.')).toBeInTheDocument()
      expect(screen.getByText('Enter a whole number from 1 to 32.')).toBeInTheDocument()
      await expectNoA11yViolations(container)

      await user.type(dataDirInput, '/valid-dir')
      await user.clear(maxWorkersInput)
      await user.type(maxWorkersInput, '10')
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await screen.findByRole('alert')
      await expectNoA11yViolations(container)

      act(() => {
        fake.setSnapshot({
          status: 'loading',
          value: undefined,
          base: undefined,
          user: undefined,
          revision: undefined,
          writable: false,
        })
      })
      await expectNoA11yViolations(container)

      act(() => {
        fake.setSnapshot({
          status: 'unavailable',
          value: undefined,
          base: undefined,
          user: undefined,
          revision: undefined,
          writable: false,
        })
      })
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
      await expectNoA11yViolations(container)
    } finally {
      harness.disposeEffects()
    }
  })

  it('clamps maxHeight to available space above bottom edge and clears to CSS fallback when unmeasured', () => {
    const fake = createFakeConfigForms()
    const harness = applyClientPlugin({ configForms: fake.service })
    let mockBottom = 433
    let mockHeight = 300
    const rectSpy = vi
      .spyOn(HTMLDialogElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => new DOMRect(0, mockBottom - mockHeight, 640, mockHeight))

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
      const dialog = screen.getByRole('dialog', { name: 'SwarmBeat Settings' })
      expect(dialog.style.maxHeight).toBe('349px')

      mockBottom = 350
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(dialog.style.maxHeight).toBe('266px')

      mockBottom = 760
      mockHeight = 400
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(dialog.style.maxHeight).toBe('400px')

      mockBottom = 433
      mockHeight = 300
      document.documentElement.style.setProperty('--dsh-frame-top-clearance', '80px')
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(dialog.style.maxHeight).toBe('333px')

      document.documentElement.setAttribute('data-fullscreen', '')
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(dialog.style.maxHeight).toBe('349px')

      mockBottom = 0
      mockHeight = 0
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(dialog.style.maxHeight).toBe('')
    } finally {
      rectSpy.mockRestore()
      document.documentElement.style.removeProperty('--dsh-frame-top-clearance')
      document.documentElement.removeAttribute('data-fullscreen')
      harness.disposeEffects()
    }
  })

  it('fetches /api/agy-swarm/models and /api/agy-swarm/executor on open, preserves effort when metadata is unavailable, keeps whitespace/slash IDs verbatim, handles 409 reload and reopen reset, separates Save Executor from Profile Reset/Save, and passes axe in en/zh', async () => {
    const user = userEvent.setup()
    const base = {
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    }
    const fake = createFakeConfigForms({ ...base, maxLiveWorkers: 12 })
    fake.setSnapshot({
      status: 'ready',
      value: { ...base, maxLiveWorkers: 12 },
      base,
      user: { maxLiveWorkers: 12 },
      revision: 3,
      writable: true,
    })

    let catalogFetches = 0
    let executorState = {
      provider: 'prov-a',
      model: 'shared/alpha ',
      effort: 'high',
      createdAt: 1_700_000_000_000,
      rev: 1,
    }
    let nextPostConflict = false
    const postedBodies: Array<Record<string, unknown>> = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === '/api/agy-swarm/models') {
        catalogFetches += 1
        return new Response(
          JSON.stringify({
            models: [
              {
                provider: 'prov-a',
                id: 'shared/alpha ',
                display_name: 'Alpha',
                efforts: [
                  { id: 'low', name: 'Low' },
                  { id: 'high', name: 'High' },
                ],
                defaultEffort: 'low',
                metadata_status: 'ready',
              },
              {
                provider: 'prov-b',
                id: 'shared/alpha ',
                display_name: 'Alpha',
                efforts: [{ id: 'low', name: 'Low' }],
                metadata_status: 'ready',
              },
              {
                provider: 'prov-b',
                id: 'group/cli-pool',
                display_name: 'CLI Pool',
                efforts: [{ id: 'medium', name: 'Medium' }],
                metadata_status: 'ready',
              },
              {
                provider: 'prov-a',
                id: 'no-effort',
                display_name: 'Plain',
                efforts: [],
                metadata_status: 'ready',
              },
              {
                provider: 'prov-b',
                id: 'meta-broken',
                display_name: 'Broken Meta',
                efforts: [],
                metadata_status: 'unavailable',
              },
            ],
            unavailable_providers: ['offline-p'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.startsWith('/api/agy-swarm/executor')) {
        if ((init?.method ?? 'GET') === 'POST') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            readonly provider?: string
            readonly model?: string
            readonly effort?: string
          } & Record<string, unknown>
          postedBodies.push(body)
          if (nextPostConflict) {
            nextPostConflict = false
            executorState = { ...executorState, rev: executorState.rev + 1, effort: 'low' }
            return new Response(JSON.stringify({ error: 'stale' }), {
              status: 409,
              headers: { 'Content-Type': 'application/json' },
            })
          }
          executorState = {
            provider: body.provider ?? '',
            model: body.model ?? '',
            effort: body.effort ?? '',
            createdAt: executorState.createdAt,
            rev: executorState.rev + 1,
          }
          return new Response(JSON.stringify(executorState), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify(executorState), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`unexpected ${url}`)
    })

    const harness = applyClientPlugin({ configForms: fake.service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      const { container, rerender } = render(
        createElement(slot.component, { sessionId: 'blank-1', t: createClientTranslator('en') }),
      )
      act(() => {
        harness.emitCommandExecuted('blank-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      await waitFor(() => {
        expect(screen.getByText(/Unavailable providers: offline-p/)).toBeInTheDocument()
      })
      expect(catalogFetches).toBe(1)

      const modelSelect = screen.getByRole('combobox', { name: 'Executor model' })
      const effortSelect = screen.getByRole('combobox', { name: 'Executor effort' })
      expect(modelSelect).toHaveValue(JSON.stringify(['prov-a', 'shared/alpha ']))
      expect(effortSelect).toHaveValue('high')
      expect(screen.getByRole('option', { name: 'Follow Root' })).toBeInTheDocument()

      await user.selectOptions(modelSelect, JSON.stringify(['prov-b', 'meta-broken']))
      expect(effortSelect).toHaveValue('high')
      expect(screen.getByText(/Effort metadata unavailable/)).toBeInTheDocument()

      await user.selectOptions(modelSelect, JSON.stringify(['prov-b', 'shared/alpha ']))
      expect(effortSelect).toHaveValue('')
      expect(screen.getByText(/Cleared unsupported effort/)).toBeInTheDocument()

      act(() => {
        harness.emitConnectionReset()
      })
      await waitFor(() => {
        expect(catalogFetches).toBe(2)
      })
      expect(modelSelect).toHaveValue(JSON.stringify(['prov-b', 'shared/alpha ']))

      await user.selectOptions(modelSelect, JSON.stringify(['prov-a', 'no-effort']))
      expect(screen.getByText(/No selectable efforts/)).toBeInTheDocument()

      nextPostConflict = true
      await user.click(screen.getByRole('button', { name: 'Save Executor' }))
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/Changed elsewhere/)
      })
      expect(modelSelect).toHaveValue(JSON.stringify(['prov-a', 'no-effort']))
      expect(screen.getByRole('button', { name: 'Save Executor' })).toBeEnabled()

      await user.click(screen.getByRole('button', { name: 'Save Executor' }))
      await waitFor(() => {
        expect(screen.getByText('Saved.')).toBeInTheDocument()
      })
      expect(postedBodies.at(-1)).toEqual({
        sessionId: 'blank-1',
        provider: 'prov-a',
        model: 'no-effort',
        effort: '',
        createdAt: 1_700_000_000_000,
        rev: 2,
      })

      await user.selectOptions(modelSelect, JSON.stringify(['prov-b', 'group/cli-pool']))
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      act(() => {
        harness.emitCommandExecuted('blank-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: 'Executor model' })).toHaveValue(
          JSON.stringify(['prov-a', 'no-effort']),
        )
      })
      expect(screen.queryByText('Saved.')).toBeNull()

      await expectNoA11yViolations(container)
      rerender(
        createElement(slot.component, { sessionId: 'blank-1', t: createClientTranslator('zh') }),
      )
      expect(screen.getByRole('option', { name: '跟随所属 Root' })).toBeInTheDocument()
      await expectNoA11yViolations(container)

      await user.click(screen.getByRole('button', { name: '重置' }))
      await user.click(screen.getByRole('button', { name: '保存' }))
      expect(fake.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['maxLiveWorkers'] }], 3)
    } finally {
      fetchSpy.mockRestore()
      harness.disposeEffects()
    }
  })

  it('allows explicit Follow Root save during catalog outage and reconciles lost-reply network failures via GET', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    let executorState = {
      provider: 'prov-missing',
      model: 'gone/model',
      effort: 'ultra',
      createdAt: 1_700_000_000_500,
      rev: 5,
    }
    let failPostAfterCommit = true
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === '/api/agy-swarm/models') {
        return new Response('error', { status: 503 })
      }
      if (url.startsWith('/api/agy-swarm/executor')) {
        if ((init?.method ?? 'GET') === 'POST') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            readonly provider?: string
            readonly model?: string
            readonly effort?: string
          }
          executorState = {
            provider: body.provider ?? '',
            model: body.model ?? '',
            effort: body.effort ?? '',
            createdAt: executorState.createdAt,
            rev: executorState.rev + 1,
          }
          if (failPostAfterCommit) {
            failPostAfterCommit = false
            throw new TypeError('connection reset after commit')
          }
          return new Response(JSON.stringify(executorState), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify(executorState), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`unexpected ${url}`)
    })
    const harness = applyClientPlugin({ configForms: fake.service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      render(
        createElement(slot.component, { sessionId: 'sess-err', t: createClientTranslator('en') }),
      )
      act(() => {
        harness.emitCommandExecuted('sess-err', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      await waitFor(() => {
        expect(screen.getByText(/Model catalog unavailable/)).toBeInTheDocument()
      })
      expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
      const modelSelect = screen.getByRole('combobox', { name: 'Executor model' })
      await waitFor(() => {
        expect(modelSelect).toBeEnabled()
      })
      await user.selectOptions(modelSelect, '')
      await user.click(screen.getByRole('button', { name: 'Save Executor' }))
      await waitFor(() => {
        expect(screen.getByText('Saved.')).toBeInTheDocument()
      })
      expect(fake.mutate).not.toHaveBeenCalled()
      expect(executorState).toMatchObject({ provider: '', model: '', rev: 6 })
    } finally {
      fetchSpy.mockRestore()
      harness.disposeEffects()
    }
  })

  it.each(['models', 'executor?sessionId=sess-abort'])(
    'aborts the in-flight %s request on Escape',
    async (endpoint) => {
      const user = userEvent.setup()
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(() => new Promise<Response>(() => {}))
      const harness = applyClientPlugin({ configForms: createFakeConfigForms().service })
      try {
        const slot = getSettingsOverlaySlot(harness)!
        render(
          createElement(slot.component, {
            sessionId: 'sess-abort',
            t: createClientTranslator('en'),
          }),
        )
        act(() => {
          harness.emitCommandExecuted('sess-abort', 'swarmit', {
            kind: 'success',
            text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
          })
        })
        const request = fetchSpy.mock.calls.find(([url]) => url === `/api/agy-swarm/${endpoint}`)
        const signal = request?.[1]?.signal
        expect(signal).toHaveProperty('aborted', false)
        await user.keyboard('{Escape}')
        expect(signal).toHaveProperty('aborted', true)
      } finally {
        fetchSpy.mockRestore()
        harness.disposeEffects()
      }
    },
  )

  it('keeps the reopened catalog when the previous request resolves late', async () => {
    const user = userEvent.setup()
    const previous = Promise.withResolvers<Response>()
    const catalog = (id: string) =>
      Response.json({
        models: [{ provider: 'p', id, display_name: id, efforts: [], metadata_status: 'ready' }],
      })
    let requests = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url === '/api/agy-swarm/models')
        return ++requests === 1 ? previous.promise : catalog('new')
      return Response.json({ provider: '', model: '', effort: '', createdAt: 1, rev: 0 })
    })
    const harness = applyClientPlugin({ configForms: createFakeConfigForms().service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      render(
        createElement(slot.component, { sessionId: 'sess-late', t: createClientTranslator('en') }),
      )
      const open = () =>
        act(() => {
          harness.emitCommandExecuted('sess-late', 'swarmit', {
            kind: 'success',
            text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
          })
        })
      open()
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      open()
      expect(await screen.findByRole('option', { name: 'p · new' })).toBeInTheDocument()
      await act(async () => {
        previous.resolve(catalog('old'))
        await previous.promise
      })
      expect(screen.getByRole('option', { name: 'p · new' })).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: 'p · old' })).toBeNull()
    } finally {
      harness.disposeEffects()
    }
  })

  it('prevents stale in-flight GETs from rolling back saved Executor revisions and holds saving until 409 refresh settles', async () => {
    const user = userEvent.setup()
    const fake = createFakeConfigForms()
    let getCount = 0
    let postCount = 0
    let resolveSlowGet: ((res: Response) => void) | undefined
    let resolve409Get: ((res: Response) => void) | undefined
    const postedRevs: number[] = []
    let slowGetAborted = false

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === '/api/agy-swarm/models') {
        return new Response(
          JSON.stringify({
            models: [
              {
                provider: 'prov-a',
                id: 'model-a',
                display_name: 'Model A',
                efforts: [
                  { id: 'low', name: 'Low' },
                  { id: 'high', name: 'High' },
                ],
                metadata_status: 'ready',
              },
            ],
            unavailable_providers: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.startsWith('/api/agy-swarm/executor')) {
        if ((init?.method ?? 'GET') === 'POST') {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            readonly rev: number
            readonly provider: string
            readonly model: string
            readonly effort: string
          }
          postedRevs.push(body.rev)
          postCount += 1
          if (postCount === 1) {
            return new Response(
              JSON.stringify({
                provider: body.provider,
                model: body.model,
                effort: body.effort,
                createdAt: 1000,
                rev: 1,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          if (postCount === 2) {
            return new Response(JSON.stringify({ error: 'Executor' }), {
              status: 409,
              headers: { 'Content-Type': 'application/json' },
            })
          }
          return new Response(
            JSON.stringify({
              provider: body.provider,
              model: body.model,
              effort: body.effort,
              createdAt: 1000,
              rev: body.rev + 1,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        getCount += 1
        if (getCount === 1) {
          return new Response(
            JSON.stringify({ provider: '', model: '', effort: '', createdAt: 1000, rev: 0 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (getCount === 2) {
          return await new Promise<Response>((resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              slowGetAborted = true
              reject(new Error('aborted'))
            })
            resolveSlowGet = resolve
          })
        }
        return await new Promise<Response>((resolve) => {
          resolve409Get = resolve
        })
      }
      throw new Error(`unexpected ${url}`)
    })

    const harness = applyClientPlugin({ configForms: fake.service })
    try {
      const slot = getSettingsOverlaySlot(harness)!
      render(
        createElement(slot.component, { sessionId: 'sess-race', t: createClientTranslator('en') }),
      )
      act(() => {
        harness.emitCommandExecuted('sess-race', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })

      const modelSelect = await screen.findByRole('combobox', { name: 'Executor model' })
      await waitFor(() => expect(modelSelect).toBeEnabled())

      act(() => {
        harness.emitCommandExecuted('sess-race', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      })
      await waitFor(() => expect(getCount).toBe(2))

      const optionValue = JSON.stringify(['prov-a', 'model-a'])
      await user.selectOptions(modelSelect, optionValue)
      const effortSelect = screen.getByRole('combobox', { name: 'Executor effort' })
      await user.selectOptions(effortSelect, 'high')
      await user.click(screen.getByRole('button', { name: 'Save Executor' }))
      await waitFor(() => expect(screen.getByText('Saved.')).toBeInTheDocument())

      if (!slowGetAborted && resolveSlowGet) {
        await act(async () => {
          resolveSlowGet!(
            new Response(
              JSON.stringify({ provider: '', model: '', effort: '', createdAt: 1000, rev: 0 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          )
          await new Promise((r) => setTimeout(r, 10))
        })
      }

      expect(modelSelect).toHaveValue(optionValue)
      expect(effortSelect).toHaveValue('high')

      await user.selectOptions(effortSelect, 'low')
      await user.click(screen.getByRole('button', { name: 'Save Executor' }))
      await waitFor(() => expect(resolve409Get).toBeDefined())
      expect(postedRevs).toEqual([0, 1])

      expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'Save Executor' })).not.toBeInTheDocument()

      await act(async () => {
        resolve409Get!(
          new Response(
            JSON.stringify({
              provider: 'prov-a',
              model: 'model-a',
              effort: 'high',
              createdAt: 1000,
              rev: 2,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
      })

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Save Executor' })).toBeInTheDocument()
      })
      await user.selectOptions(effortSelect, 'low')
      await user.click(screen.getByRole('button', { name: 'Save Executor' }))
      await waitFor(() => expect(postedRevs).toEqual([0, 1, 2]))
    } finally {
      fetchSpy.mockRestore()
      harness.disposeEffects()
    }
  })
})

describe('Settings field assignment', () => {
  it.each([1, 32])('accepts the worker limit %i', (value) => {
    const target = { maxLiveWorkers: 8 }
    expect(assignSwarmSettingsField(target, 'maxLiveWorkers', value)).toBe(true)
    expect(target.maxLiveWorkers).toBe(value)
  })

  it.each([0, 33, 1.5, '12'])('rejects %j without changing the worker limit', (value) => {
    const target = { maxLiveWorkers: 8 }
    expect(assignSwarmSettingsField(target, 'maxLiveWorkers', value)).toBe(false)
    expect(target.maxLiveWorkers).toBe(8)
  })
})

describe('SwarmSettingsPopover save outcomes', () => {
  afterEach(cleanup)

  async function editSettings(onSave: SwarmSettingsPopoverProps['onSave']) {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const popover = (maxLiveWorkers: number, revision: number) => (
      <SwarmSettingsPopover
        open
        t={createClientTranslator('en')}
        onSave={onSave}
        onClose={onClose}
        form={{
          status: 'ready',
          writable: true,
          revision,
          user: undefined,
          base: DEFAULT_SWARM_SETTINGS_VALUES,
          value: { ...DEFAULT_SWARM_SETTINGS_VALUES, maxLiveWorkers },
        }}
      />
    )
    const view = render(popover(8, 1))
    const input = screen.getByRole('spinbutton', { name: 'Max live workers' })
    await user.clear(input)
    await user.type(input, '12')
    view.rerender(popover(20, 2))
    expect(input).toHaveValue(12)
    const save = screen.getByRole('button', { name: 'Save' })
    await user.click(save)
    expect(onClose).not.toHaveBeenCalled()
    return { user, input, save }
  }

  it('restores the latest host values on refusal', async () => {
    const { input, save } = await editSettings(async () => false)
    expect(screen.getByRole('alert')).toHaveTextContent(/modified concurrently/)
    expect(input).toHaveValue(20)
    expect(save).toBeDisabled()
  })

  it('retries the same draft at its original revision after a transport failure', async () => {
    const onSave = vi
      .fn<SwarmSettingsPopoverProps['onSave']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(true)
    const { user, input, save } = await editSettings(onSave)
    expect(screen.getByRole('alert')).toHaveTextContent(/Failed to save settings/)
    expect(input).toHaveValue(12)
    expect(save).toBeEnabled()
    await user.click(save)
    expect(onSave).toHaveBeenNthCalledWith(
      2,
      [{ op: 'set', path: ['maxLiveWorkers'], value: 12 }],
      1,
    )
  })
})
