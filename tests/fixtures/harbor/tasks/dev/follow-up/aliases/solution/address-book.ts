import { splitAliases } from './aliases.ts'

export function mergeAliases(fields: readonly string[]) {
  return [...new Set(fields.flatMap(splitAliases))]
}

type ContactFragment = { readonly id: string; readonly fields: readonly string[] }

function collectContacts(records: readonly ContactFragment[]) {
  const groups = new Map<string, string[]>()
  for (const { id, fields } of records) {
    const group = groups.get(id) ?? []
    group.push(...fields)
    groups.set(id, group)
  }
  return Array.from(groups, ([id, fields]) => ({ id, aliases: mergeAliases(fields) }))
}

function lookupKey(alias: string) {
  return alias
    .normalize('NFC')
    .replace(/[ \t]+/gu, ' ')
    .toLowerCase()
}

function resolveOwners(contacts: readonly { id: string; aliases: string[] }[]) {
  const owners = new Map<string, string>()
  for (const { id, aliases } of contacts) {
    const primary = aliases[0]
    if (primary && !owners.has(lookupKey(primary))) owners.set(lookupKey(primary), id)
  }
  for (const { id, aliases } of contacts) {
    for (const alias of aliases) {
      const key = lookupKey(alias)
      if (!owners.has(key)) owners.set(key, id)
    }
  }
  return owners
}

function pack(aliases: readonly string[], maxBytes: number) {
  const pages: string[] = []
  let page = ''
  let used = 0
  for (const alias of aliases) {
    const encoded = alias.replace(/[\\,|]/gu, '\\$&')
    const bytes = Buffer.byteLength(encoded)
    if (bytes > maxBytes) return { ok: false, alias, requiredBytes: bytes } as const
    if (page && used + 1 + bytes > maxBytes) {
      pages.push(page)
      page = ''
      used = 0
    }
    used += bytes + (page ? 1 : 0)
    page += (page ? '|' : '') + encoded
  }
  if (page) pages.push(page)
  return { ok: true, pages } as const
}

export function exportAliases(records: readonly ContactFragment[], maxBytes: number) {
  const merged = collectContacts(records)
  const owners = resolveOwners(merged)
  const contacts = []
  for (const { id, aliases } of merged) {
    const kept = aliases.filter((alias) => owners.get(lookupKey(alias)) === id)
    const result = pack(kept, maxBytes)
    if (!result.ok) return { ...result, id }
    contacts.push({ id, pages: result.pages })
  }
  return { ok: true, contacts } as const
}
