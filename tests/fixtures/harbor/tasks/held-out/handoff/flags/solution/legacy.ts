const LEGACY_FLAGS: Readonly<Record<string, boolean>> = {
  dark_sidebar: true,
  legacy_export: false,
  strict_webhooks: true,
}

export function resolveLegacyFlag(flag: string): boolean | undefined {
  return Object.hasOwn(LEGACY_FLAGS, flag) ? LEGACY_FLAGS[flag] : undefined
}
