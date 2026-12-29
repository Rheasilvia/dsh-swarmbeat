import { useSyncExternalStore } from 'react'
import type { SessionListSnapshot } from './client-slot-harness.ts'

export function createReactiveSessionList(initial: SessionListSnapshot) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    setSnapshot: (next: SessionListSnapshot) => {
      snapshot = next
      for (const listener of [...listeners]) {
        listener()
      }
    },
    useSessions: <R>(selector: (s: SessionListSnapshot) => R): R =>
      useSyncExternalStore(
        (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        () => selector(snapshot),
        () => selector(snapshot),
      ),
  }
}
