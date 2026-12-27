import { cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE } from '@shared'
import * as clientPlugin from '@client'

function createSpyClientContext(options: {
  readonly modules?: unknown
  readonly warn?: (message: unknown) => void
}) {
  const registeredSlots: string[] = []
  const registeredLocales: string[] = []
  const injectedDeps: string[][] = []
  const listenedEvents: string[] = []
  const effects: Array<() => void> = []

  const ctx = {
    ...(options.modules !== undefined ? { modules: options.modules } : {}),
    ...(options.warn !== undefined ? { logger: { warn: options.warn } } : {}),
    get: (name: string) => (name === 'modules' ? options.modules : undefined),
    effect: (fn: () => (() => void) | void) => {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return dispose
    },
    on: (eventName: string, _listener: (...args: unknown[]) => void) => {
      listenedEvents.push(eventName)
      return () => undefined
    },
    locale: {
      register: (ns: string) => {
        registeredLocales.push(ns)
        return () => undefined
      },
      bind: () => (key: string) => key,
      getSnapshot: () => ({ active: 'en', locales: [], revision: 1 }),
      subscribe: () => () => undefined,
    },
    slots: {
      inject: (_name: string, fn: () => unknown) => {
        const dispose = fn()
        return typeof dispose === 'function' ? dispose : () => undefined
      },
      register: (descriptor: { readonly name: string }) => {
        registeredSlots.push(descriptor.name)
        return () => undefined
      },
    },
    inject: (deps: readonly string[], _fn: (scope: unknown) => void) => {
      injectedDeps.push([...deps])
      return { dispose: () => undefined }
    },
  }

  return {
    ctx,
    registeredSlots,
    registeredLocales,
    injectedDeps,
    listenedEvents,
    dispose: () => {
      for (const fn of effects.splice(0)) fn()
    },
  }
}

describe('dynamic client plugin runtime admission', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('preserves the Cordis client entrypoint contract without adding modules to inject', () => {
    expect(Object.keys(clientPlugin).sort()).toEqual(['apply', 'inject'])
    expect(clientPlugin.inject).toEqual(['slots', 'locale'])
  })

  it('registers client UI on supported 0.3 and 0.4 releases via modules.manifest.release.version without injecting modules', () => {
    for (const version of ['0.3.0-rc.1', '0.3.0-rc.5', '0.3.1', '0.4.0-rc.1', '0.4.0', '0.4.2']) {
      const addWindowSpy = vi.spyOn(window, 'addEventListener')
      const spy = createSpyClientContext({
        modules: {
          version: 'client',
          manifest: {
            rev: 'rev-1',
            release: { version },
            modules: [],
            plugins: [],
          },
        },
      })

      clientPlugin.apply(spy.ctx as never)
      try {
        expect(spy.registeredLocales.length, version).toBeGreaterThan(0)
        expect(spy.registeredSlots.length, version).toBeGreaterThan(0)
        expect(spy.injectedDeps.flat(), version).not.toContain('modules')
        expect(addWindowSpy).toHaveBeenCalledWith('offline', expect.any(Function))
      } finally {
        spy.dispose()
        addWindowSpy.mockRestore()
      }
    }
  })

  it('registers zero slots, locales, bridges, streams, or DOM listeners on missing, malformed, or unsupported releases', () => {
    const rejectedCases: ReadonlyArray<{ readonly label: string; readonly modules: unknown }> = [
      { label: 'missing modules service', modules: undefined },
      { label: 'missing manifest', modules: { version: 'client' } },
      { label: 'missing release object', modules: { version: 'client', manifest: { rev: '1' } } },
      {
        label: 'modules.version spoofed with missing manifest.release.version',
        modules: { version: '0.3.0-rc.5', manifest: { rev: '1' } },
      },
      {
        label: 'malformed release version',
        modules: { version: 'client', manifest: { rev: '1', release: { version: 'bad' } } },
      },
      {
        label: '0.2.2-rc.5',
        modules: { version: 'client', manifest: { rev: '1', release: { version: '0.2.2-rc.5' } } },
      },
      {
        label: '0.3.0-rc.0',
        modules: { version: 'client', manifest: { rev: '1', release: { version: '0.3.0-rc.0' } } },
      },
      {
        label: '0.4.0-rc.0',
        modules: { version: 'client', manifest: { rev: '1', release: { version: '0.4.0-rc.0' } } },
      },
      {
        label: '0.4.0-rc.1.preview',
        modules: {
          version: 'client',
          manifest: { rev: '1', release: { version: '0.4.0-rc.1.preview' } },
        },
      },
      {
        label: '0.4.1-rc.1',
        modules: { version: 'client', manifest: { rev: '1', release: { version: '0.4.1-rc.1' } } },
      },
      {
        label: '0.5.0',
        modules: { version: 'client', manifest: { rev: '1', release: { version: '0.5.0' } } },
      },
    ]

    for (const testCase of rejectedCases) {
      const warnings: string[] = []
      const addWindowSpy = vi.spyOn(window, 'addEventListener')
      const addDocSpy = vi.spyOn(document, 'addEventListener')
      const spy = createSpyClientContext({
        modules: testCase.modules,
        warn: (message) => warnings.push(String(message)),
      })

      clientPlugin.apply(spy.ctx as never)
      try {
        expect(spy.registeredLocales, testCase.label).toEqual([])
        expect(spy.registeredSlots, testCase.label).toEqual([])
        expect(spy.injectedDeps, testCase.label).toEqual([])
        expect(spy.listenedEvents, testCase.label).toEqual([])
        expect(addWindowSpy, testCase.label).not.toHaveBeenCalled()
        expect(addDocSpy, testCase.label).not.toHaveBeenCalled()
        expect(warnings.length, testCase.label).toBeGreaterThan(0)
      } finally {
        spy.dispose()
        addWindowSpy.mockRestore()
        addDocSpy.mockRestore()
      }
    }
  })

  it('permits /swarmit settings listeners on an admitted release even when host activation is disabled', () => {
    const commandListeners: Array<(...args: unknown[]) => void> = []
    const spy = createSpyClientContext({
      modules: {
        version: 'client',
        manifest: { rev: '1', release: { version: '0.3.0-rc.5' }, modules: [], plugins: [] },
      },
    })
    spy.ctx.on = (eventName: string, listener: (...args: unknown[]) => void) => {
      spy.listenedEvents.push(eventName)
      if (eventName === 'command/executed') commandListeners.push(listener)
      return () => undefined
    }

    clientPlugin.apply(spy.ctx as never)
    try {
      expect(commandListeners.length).toBe(1)
      expect(() => {
        commandListeners[0]?.('root-1', 'swarmit', {
          kind: 'success',
          text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
        })
      }).not.toThrow()
    } finally {
      spy.dispose()
    }
  })
})
