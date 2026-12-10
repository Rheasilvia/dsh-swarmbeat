import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { en as prodEn, zh as prodZh, type SwarmLocaleKey } from '#client/domain/locales'

export const playgroundZh = {
  'playground.title': 'dsh-agy-swarm 协同看板演练场',
  'playground.scenario.default': '默认并发交付 (Default)',
  'playground.scenario.fork': '无损分叉传承 (Fork)',
  'playground.scenario.quota': '配额暂停切模 (Quota)',
  'playground.scenario.stall': '全员停滞唤醒 (Stall)',
  'playground.overviewMode': '概览状态',
  'playground.overviewMode.live': '实时',
  'playground.overviewMode.stale': '过期提示',
  'playground.overviewMode.empty': '空状态',
  'playground.overviewMode.error': '异常状态',
  'playground.overviewSampleError': '概览 JSON 结构校验失败（期望 version: 1）',
  'playground.switchLocale': 'EN',
  'playground.themeDark': '深色主题',
  'playground.themeLight': '浅色主题',
  'playground.chatOpened': '已请求打开只读成员对话：',
  'playground.syncMode': '同步状态',
  'playground.syncMode.ready': '已就绪',
  'playground.syncMode.loading': '加载中',
  'playground.syncMode.error': '同步失败',
  'playground.syncMode.reconnecting': '断线重连',
  'playground.syncMode.degraded': '流降级',
  'playground.previewHeading': '交互卡片预览',
} as const satisfies Record<string, string>

export type PlaygroundLocaleKey = keyof typeof playgroundZh
export type CombinedPlaygroundLocaleKey = SwarmLocaleKey | PlaygroundLocaleKey

export const playgroundEn: Record<PlaygroundLocaleKey, string> = {
  'playground.title': 'dsh-agy-swarm UI Playground',
  'playground.scenario.default': 'Default Delivery',
  'playground.scenario.fork': 'Fork Handoff',
  'playground.scenario.quota': 'Quota Switch',
  'playground.scenario.stall': 'Stall Recovery',
  'playground.overviewMode': 'Overview State',
  'playground.overviewMode.live': 'Live',
  'playground.overviewMode.stale': 'Stale',
  'playground.overviewMode.empty': 'Empty',
  'playground.overviewMode.error': 'Error',
  'playground.overviewSampleError': 'Invalid view.json payload (expected version: 1)',
  'playground.switchLocale': '中文',
  'playground.themeDark': 'Dark theme',
  'playground.themeLight': 'Light theme',
  'playground.chatOpened': 'Requested worker chat view:',
  'playground.syncMode': 'Sync State',
  'playground.syncMode.ready': 'Ready',
  'playground.syncMode.loading': 'Loading',
  'playground.syncMode.error': 'Sync Error',
  'playground.syncMode.reconnecting': 'Reconnecting',
  'playground.syncMode.degraded': 'Degraded',
  'playground.previewHeading': 'Interactive Cards Preview',
}

export type PlaygroundLocale = 'en' | 'zh'

const COMBINED_ZH: Readonly<Record<CombinedPlaygroundLocaleKey, string>> = {
  ...prodZh,
  ...playgroundZh,
}

const COMBINED_EN: Readonly<Record<CombinedPlaygroundLocaleKey, string>> = {
  ...prodEn,
  ...playgroundEn,
}

export function createPlaygroundTranslator(
  locale: PlaygroundLocale,
): Translate<CombinedPlaygroundLocaleKey> {
  const dict = locale === 'en' ? COMBINED_EN : COMBINED_ZH
  return ((key: CombinedPlaygroundLocaleKey) => dict[key]) as Translate<CombinedPlaygroundLocaleKey>
}

export function createClientTranslator(locale: PlaygroundLocale): Translate<SwarmLocaleKey> {
  const dict = locale === 'en' ? prodEn : prodZh
  return ((key: SwarmLocaleKey) => dict[key]) as Translate<SwarmLocaleKey>
}
