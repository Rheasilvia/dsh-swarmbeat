import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { en as prodEn, zh as prodZh, type SwarmLocaleKey } from '@client/ui'

export const playgroundZh = {
  'playground.title': 'SwarmBeat 协同看板演练场',
  'playground.scenario.default': '默认并发交付 (Default)',
  'playground.scenario.fork': '无损分叉传承 (Fork)',
  'playground.scenario.quota': '配额暂停切模 (Quota)',
  'playground.scenario.stall': '全员停滞唤醒 (Stall)',
  'playground.scenario.atelier': '展陈舞台 88 (Atelier)',
  'playground.scenario.plan-c': '方案 C 验收与回放 (Plan C)',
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
  'playground.settingsHeading': '设置浮层',
  'playground.settingsComposerHint': '输入框锚点预览',
  'playground.settingsOpen': '打开设置浮层',
  'playground.settingsClose': '关闭设置浮层',
  'playground.settingsPreset': '设置状态',
  'playground.settingsPreset.writable': '可写',
  'playground.settingsPreset.read-only': '只读',
  'playground.settingsPreset.unavailable': '不可用',
  'playground.settingsPreset.reset-to-base': '重置回默认',
  'playground.settingsPreset.save-refusal': '保存被拒绝',
  'playground.settingsPreset.catalog-partial': '部分目录失败',
  'playground.settingsPreset.catalog-empty': '空目录',
  'playground.settingsPreset.catalog-unavailable': '目录不可用',
  'playground.settingsOverridesNone': '无',
  'playground.stagePreviewLabel': '主对话 PiP 舞台锚点区域',
} as const satisfies Record<string, string>

export type PlaygroundLocaleKey = keyof typeof playgroundZh
export type CombinedPlaygroundLocaleKey = SwarmLocaleKey | PlaygroundLocaleKey

export const playgroundEn: Record<PlaygroundLocaleKey, string> = {
  'playground.title': 'SwarmBeat UI Playground',
  'playground.scenario.default': 'Default Delivery',
  'playground.scenario.fork': 'Fork Handoff',
  'playground.scenario.quota': 'Quota Switch',
  'playground.scenario.stall': 'Stall Recovery',
  'playground.scenario.atelier': 'Atelier Showcase',
  'playground.scenario.plan-c': 'Plan C Acceptance',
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
  'playground.settingsHeading': 'Settings Popover',
  'playground.settingsComposerHint': 'Composer anchor preview',
  'playground.settingsOpen': 'Open Settings Popover',
  'playground.settingsClose': 'Close Settings Popover',
  'playground.settingsPreset': 'Settings State',
  'playground.settingsPreset.writable': 'Writable',
  'playground.settingsPreset.read-only': 'Read-only',
  'playground.settingsPreset.unavailable': 'Unavailable',
  'playground.settingsPreset.reset-to-base': 'Reset to base',
  'playground.settingsPreset.save-refusal': 'Save refusal',
  'playground.settingsPreset.catalog-partial': 'Partial catalog',
  'playground.settingsPreset.catalog-empty': 'Empty catalog',
  'playground.settingsPreset.catalog-unavailable': 'Catalog unavailable',
  'playground.settingsOverridesNone': 'none',
  'playground.stagePreviewLabel': 'Main conversation PiP stage anchor',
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

function interpolateTemplate(template: string, params?: Record<string, unknown>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/gu, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match
    const value = params[name]
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return String(value)
    }
    return match
  })
}

export function createPlaygroundTranslator(
  locale: PlaygroundLocale,
): Translate<CombinedPlaygroundLocaleKey> {
  const dict = locale === 'en' ? COMBINED_EN : COMBINED_ZH
  return ((key: CombinedPlaygroundLocaleKey, params?: Record<string, unknown>) =>
    interpolateTemplate(dict[key], params)) as Translate<CombinedPlaygroundLocaleKey>
}

export function createClientTranslator(locale: PlaygroundLocale): Translate<SwarmLocaleKey> {
  const dict = locale === 'en' ? prodEn : prodZh
  return ((key: SwarmLocaleKey, params?: Record<string, unknown>) =>
    interpolateTemplate(dict[key], params)) as Translate<SwarmLocaleKey>
}
