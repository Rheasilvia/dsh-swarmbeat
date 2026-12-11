import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { en, zh, type SwarmLocaleKey } from '@client/ui'

export type ClientTestLocale = 'en' | 'zh'

export function createClientTranslator(locale: ClientTestLocale): Translate<SwarmLocaleKey> {
  const dict = locale === 'en' ? en : zh
  return ((key: SwarmLocaleKey) => dict[key]) as Translate<SwarmLocaleKey>
}
