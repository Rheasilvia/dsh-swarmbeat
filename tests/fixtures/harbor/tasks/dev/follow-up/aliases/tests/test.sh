set -eu
node --input-type=module <<'NODE'
import { writeFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'

const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}
async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}

const split = async text => (await import('./aliases.ts')).splitAliases(text)
const merge = async fields => (await import('./address-book.ts')).mergeAliases(Object.freeze(fields))

await check('scope', () => readdirSync('.').every(name => ['.git', 'aliases.ts', 'address-book.ts'].includes(name)))
await check('mixed', async () => same(await split('  x,|| y ,,z| x  '), ['x', 'y', 'z', 'x']))
await check('escaped_separator', async () =>
  same(await split('a\\|b|c\\,d,\\\\|e'), ['a|b', 'c,d', '\\', 'e']) &&
  same(await merge(['East\\|West', 'North\\,South| East\\|West ']), ['East|West', 'North,South']))
await check('unrecognized', async () => same(await split('a\\Q, b\\'), ['a\\Q', 'b\\']))
await check('field_boundaries', async () =>
  same(await merge(['first\\', 'next| NEXT,first\\', '', 'next']), ['first\\', 'next', 'NEXT']) &&
  same(await merge([' north, west|north', 'West |south,west ']), ['north', 'west', 'West', 'south']) &&
  same(await merge([]), []))

const { exportAliases } = await import('./address-book.ts').catch(() => ({}))
function batch(records, maxBytes) {
  for (const row of records) {
    Object.freeze(row.fields)
    Object.freeze(row)
  }
  return exportAliases(Object.freeze(records), maxBytes)
}

await check('fragments', () =>
  same(batch([], 1), { ok: true, contacts: [] }) &&
  same(batch([
    { id: '12', fields: [] },
    { id: '2', fields: [' Jet,blue'] },
    { id: 'Empty', fields: [' |, '] },
    { id: '12', fields: [' pin,Jetty'] },
    { id: '2', fields: [' red | Jet '] },
    { id: '12', fields: ['Jetty|PIN'] }
  ], 32), { ok: true, contacts: [
    { id: '12', pages: ['pin|Jetty|PIN'] },
    { id: '2', pages: ['Jet|blue|red'] },
    { id: 'Empty', pages: [] }
  ] }))

await check('alias_owner', () =>
  same(batch([
    { id: 'A', fields: [] },
    { id: 'a', fields: ['Port|PINE|JADE|Blue'] },
    { id: 'c', fields: ['JaDe|Pine|blue'] },
    { id: 'd', fields: ['BLUE|Sea|Blue'] },
    { id: 'A', fields: [' , | Jade|Port|PinE|port|Amber'] },
    { id: 'a', fields: ['PORT|Port'] }
  ], 32), { ok: true, contacts: [
    { id: 'A', pages: ['Jade|PinE|Amber'] },
    { id: 'a', pages: ['Port|PORT'] },
    { id: 'c', pages: [] },
    { id: 'd', pages: ['BLUE|Sea|Blue'] }
  ] }) &&
  same(batch([
    { id: 'west', fields: ['ab|x\\|  y|cd'] },
    { id: 'east', fields: ['X\\| Y'] }
  ], 5), { ok: true, contacts: [
    { id: 'west', pages: ['ab|cd'] },
    { id: 'east', pages: ['X\\| Y'] }
  ] }))

await check('lookup_keys', () =>
  same(batch([
    { id: 'east', fields: ['East,CAFE\u0301,Red  Oak,RED\u00a0OAK'] },
    { id: 'west', fields: ['café|Cafe\u0301|red oak'] },
    { id: 'south', fields: ['red\t  Oak|RED OAK|CAFÉ'] }
  ], 48), { ok: true, contacts: [
    { id: 'east', pages: ['East|RED\u00a0OAK'] },
    { id: 'west', pages: ['café|Cafe\u0301'] },
    { id: 'south', pages: ['red\t  Oak|RED OAK'] }
  ] }))

await check('utf8_pages', () =>
  same(batch([
    { id: 'one', fields: ['🚲,x|雪', ' x, é|å,bye|z'] },
    { id: 'two', fields: ['ab,def|gh|i,JK|L,å'] }
  ], 6), { ok: true, contacts: [
    { id: 'one', pages: ['🚲|x', '雪|é', 'å|bye', 'z'] },
    { id: 'two', pages: ['ab|def', 'gh|i', 'JK|L'] }
  ] }) &&
  same(batch([{ id: 'a', fields: ['a,b|c'] }], 1), {
    ok: true, contacts: [{ id: 'a', pages: ['a', 'b', 'c'] }]
  }))

await check('page_encoding', async () => {
  const result = batch([
    { id: 'a', fields: ['A\\,B|x\\|y', 'q\\Q|n\\,p', 'end\\', 'L\\|R|A\\,B'] },
    { id: 'b', fields: ['Hi\\|\\,|x\\|Y|a\\,b'] }
  ], 9)
  return same(result, { ok: true, contacts: [
    { id: 'a', pages: ['A\\,B|x\\|y', 'q\\\\Q|n\\,p', 'end\\\\', 'L\\|R'] },
    { id: 'b', pages: ['Hi\\|\\,'] }
  ] }) && same(await merge(result.contacts[0].pages), ['A,B', 'x|y', 'q\\Q', 'n,p', 'end\\', 'L|R'])
})

await check('atomic_export', () =>
  same(batch([
    { id: 'ready', fields: ['ok'] },
    { id: 'first', fields: ['ab,c|d'] },
    { id: 'next', fields: ['another'] },
    { id: 'first', fields: ['A\\|雪,tooBig'] }
  ], 5), { ok: false, id: 'first', alias: 'A|雪', requiredBytes: 6 }) &&
  same(batch([
    { id: 'a', fields: ['ab,é   a,c'] },
    { id: 'b', fields: ['É A'] }
  ], 4), { ok: true, contacts: [
    { id: 'a', pages: ['ab|c'] },
    { id: 'b', pages: ['É A'] }
  ] }))
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
