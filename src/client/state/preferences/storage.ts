import { z } from 'zod'

export interface StorageAdapter {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  subscribeExternalChange?(key: string, listener: () => void): () => void
}

export interface MemoryStorageAdapter extends StorageAdapter {
  simulateExternalSet(key: string, value: string | null): void
}

export interface VersionedStorageStoreOptions<T> {
  readonly key: string
  readonly version: number
  readonly schema: z.ZodType<T>
  readonly defaults: () => T
  readonly migrate?: (rawVersion: number, rawData: unknown) => T | null
  readonly storage?: StorageAdapter
  readonly onExternalChange?: (next: T, prev: T) => void
}

export interface VersionedStorageStore<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
  update(updater: (prev: T) => T): void
  reset(): void
  dispose(): void
}

const StorageEnvelopeSchema = z.object({
  version: z.number().int(),
  data: z.unknown(),
})

export function createMemoryStorageAdapter(
  initial: Readonly<Record<string, string>> = {},
): MemoryStorageAdapter {
  const entries = new Map<string, string>(Object.entries(initial))
  const listenersByKey = new Map<string, Set<() => void>>()

  function notifyKey(key: string): void {
    const set = listenersByKey.get(key)
    if (set === undefined) return
    for (const listener of [...set]) {
      listener()
    }
  }

  return {
    getItem(key) {
      return entries.get(key) ?? null
    },
    setItem(key, value) {
      entries.set(key, value)
    },
    removeItem(key) {
      entries.delete(key)
    },
    subscribeExternalChange(key, listener) {
      let set = listenersByKey.get(key)
      if (set === undefined) {
        set = new Set()
        listenersByKey.set(key, set)
      }
      set.add(listener)
      return () => {
        const current = listenersByKey.get(key)
        if (current === undefined) return
        current.delete(listener)
        if (current.size === 0) {
          listenersByKey.delete(key)
        }
      }
    },
    simulateExternalSet(key, value) {
      if (value === null) {
        entries.delete(key)
      } else {
        entries.set(key, value)
      }
      notifyKey(key)
    },
  }
}

export function createBrowserLocalStorageAdapter(targetWindow?: Window): StorageAdapter {
  const win =
    targetWindow ?? (typeof globalThis.window !== 'undefined' ? globalThis.window : undefined)

  return {
    getItem(key) {
      if (win === undefined) return null
      try {
        return win.localStorage.getItem(key)
      } catch {
        return null
      }
    },
    setItem(key, value) {
      if (win === undefined) return
      try {
        win.localStorage.setItem(key, value)
      } catch {
        return
      }
    },
    removeItem(key) {
      if (win === undefined) return
      try {
        win.localStorage.removeItem(key)
      } catch {
        return
      }
    },
    subscribeExternalChange(key, listener) {
      if (win === undefined || typeof win.addEventListener !== 'function') {
        return () => {}
      }
      const handler = (event: StorageEvent): void => {
        if (event.key === null || event.key === key) {
          listener()
        }
      }
      win.addEventListener('storage', handler)
      return () => {
        win.removeEventListener('storage', handler)
      }
    },
  }
}

export function createVersionedStorageStore<T>(
  options: VersionedStorageStoreOptions<T>,
): VersionedStorageStore<T> {
  const storage = options.storage ?? createBrowserLocalStorageAdapter()
  const listeners = new Set<() => void>()
  let disposed = false

  function decodeRaw(raw: string | null): T | null {
    if (raw === null) return null
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return null
    }
    const envelope = StorageEnvelopeSchema.safeParse(json)
    if (!envelope.success) return null
    if (envelope.data.version === options.version) {
      const parsed = options.schema.safeParse(envelope.data.data)
      return parsed.success ? parsed.data : null
    }
    if (options.migrate !== undefined) {
      const migrated = options.migrate(envelope.data.version, envelope.data.data)
      if (migrated !== null) {
        const parsed = options.schema.safeParse(migrated)
        return parsed.success ? parsed.data : null
      }
    }
    return null
  }

  function safeRead(): T {
    let raw: string | null = null
    try {
      raw = storage.getItem(options.key)
    } catch {
      raw = null
    }
    return decodeRaw(raw) ?? options.defaults()
  }

  let cached: T = safeRead()
  let lastSerialized = JSON.stringify({ version: options.version, data: cached })

  function emit(): void {
    for (const listener of [...listeners]) {
      listener()
    }
  }

  let externalUnsub: (() => void) | null = null

  function attachExternal(): void {
    if (externalUnsub !== null) return
    externalUnsub =
      storage.subscribeExternalChange?.(options.key, () => {
        if (disposed) return
        const prev = cached
        const next = safeRead()
        const serialized = JSON.stringify({ version: options.version, data: next })
        if (serialized === lastSerialized) return
        cached = next
        lastSerialized = serialized
        options.onExternalChange?.(next, prev)
        emit()
      }) ?? null
  }

  attachExternal()

  return {
    getSnapshot() {
      return cached
    },
    subscribe(listener) {
      if (disposed) {
        disposed = false
        const refreshed = safeRead()
        const serialized = JSON.stringify({ version: options.version, data: refreshed })
        if (serialized !== lastSerialized) {
          cached = refreshed
          lastSerialized = serialized
        }
        attachExternal()
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    update(updater) {
      if (disposed) return
      const candidate = updater(cached)
      if (Object.is(candidate, cached)) return
      const validated = options.schema.safeParse(candidate)
      if (!validated.success) return
      const next = validated.data
      const serialized = JSON.stringify({ version: options.version, data: next })
      if (serialized === lastSerialized) return
      cached = next
      lastSerialized = serialized
      try {
        storage.setItem(options.key, serialized)
      } catch {
        emit()
        return
      }
      emit()
    },
    reset() {
      if (disposed) return
      const fresh = options.defaults()
      cached = fresh
      lastSerialized = JSON.stringify({ version: options.version, data: fresh })
      try {
        storage.removeItem(options.key)
      } catch {
        emit()
        return
      }
      emit()
    },
    dispose() {
      if (disposed) return
      disposed = true
      externalUnsub?.()
      externalUnsub = null
      listeners.clear()
    },
  }
}
