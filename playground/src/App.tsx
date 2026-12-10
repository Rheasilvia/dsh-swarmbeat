import { useEffect, useState } from 'react'
import { SwarmPlaygroundWorkbench } from '../../src/packages/client/preview.tsx'

type ThemeMode = 'light' | 'dark'

export function App() {
  const [theme, setTheme] = useState<ThemeMode>('light')

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme
  }, [theme])

  return (
    <main className="shell">
      <SwarmPlaygroundWorkbench
        initialLocale="zh"
        initialScenario="default"
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
      />
    </main>
  )
}
