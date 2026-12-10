import { useEffect, useState } from 'react'
import { createUiPreferencesStore, type UiPreferencesStore } from '#client/prefs'
import {
  SwarmPlaygroundWorkbench,
  createPlaygroundPreferencesStore,
  resolvePlaygroundTheme,
  usePlaygroundPreferences,
  type PlaygroundPreferencesStore,
} from '#client/preview'

export function App() {
  const [playgroundPrefsStore] = useState<PlaygroundPreferencesStore>(() =>
    createPlaygroundPreferencesStore(),
  )
  const [uiPrefsStore] = useState<UiPreferencesStore>(() => createUiPreferencesStore())
  const prefs = usePlaygroundPreferences(playgroundPrefsStore)
  const resolvedTheme = resolvePlaygroundTheme(prefs.theme)

  useEffect(() => {
    return () => {
      playgroundPrefsStore.dispose()
      uiPrefsStore.dispose()
    }
  }, [playgroundPrefsStore, uiPrefsStore])

  useEffect(() => {
    document.documentElement.dataset['theme'] = resolvedTheme
  }, [resolvedTheme])

  return (
    <main className="shell">
      <SwarmPlaygroundWorkbench
        playgroundPrefsStore={playgroundPrefsStore}
        uiPrefsStore={uiPrefsStore}
        theme={resolvedTheme}
        onToggleTheme={() =>
          playgroundPrefsStore.update((prev) => ({
            ...prev,
            theme: resolvePlaygroundTheme(prev.theme) === 'light' ? 'dark' : 'light',
          }))
        }
      />
    </main>
  )
}
