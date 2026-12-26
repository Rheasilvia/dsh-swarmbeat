import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { en, zh, type SwarmLocaleKey } from '@client/ui'

export type ClientTestLocale = 'en' | 'zh'

export function createClientTranslator(locale: ClientTestLocale): Translate<SwarmLocaleKey> {
  const dict = locale === 'en' ? en : zh
  return ((key: SwarmLocaleKey, params?: Record<string, string | number>) => {
    let text: string = dict[key]
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replaceAll(`{${k}}`, String(v))
      }
    }
    return text
  }) as Translate<SwarmLocaleKey>
}
