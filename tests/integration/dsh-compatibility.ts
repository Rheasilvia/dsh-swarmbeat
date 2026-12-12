import { z } from 'zod'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [archive, rejected, ...hosts] = process.argv.slice(2)
assert(
  archive && rejected && hosts.length >= 2,
  'Expected archive, unsupported version and at least two CLI node_modules directories',
)
const manifest = z
  .looseObject({
    name: z.literal('dsh-swarmbeat'),
    engines: z.object({ dsh: z.string() }),
    peerDependencies: z.record(z.string().regex(/^@deepseek-ai\/[a-z0-9-]+$/), z.string()),
    peerDependenciesMeta: z
      .record(z.string(), z.object({ optional: z.boolean().optional() }))
      .optional(),
  })
  .parse(
    JSON.parse(
      execFileSync('tar', ['-xOzf', resolve(archive), 'package/package.json'], {
        encoding: 'utf8',
      }),
    ),
  )
const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
const results = []
for (const host of hosts) {
  const modules = resolve(host)
  const boot = resolve(modules, '@deepseek-ai/dsh-app-boot/lib/index.js')
  const { evaluatePluginCompatibility, getDshRuntimeVersion } = z
    .object({
      evaluatePluginCompatibility: z.function({ input: z.array(z.unknown()), output: z.unknown() }),
      getDshRuntimeVersion: z.function(),
    })
    .parse(await import(pathToFileURL(boot).href))
  const bootRequire = createRequire(boot)
  const semver = z
    .object({ satisfies: z.function({ input: [z.string(), z.string()], output: z.boolean() }) })
    .parse(bootRequire('semver'))
  const dsh = z.string().parse(getDshRuntimeVersion())
  const negative = z
    .looseObject({
      exempted: z.literal(false),
      runtimeVersion: z.literal(rejected),
      requirements: z.object({ 'engines.dsh': z.literal(manifest.engines.dsh) }),
    })
    .parse(evaluatePluginCompatibility(manifest, {}, rejected))
  assert.equal(evaluatePluginCompatibility(manifest), undefined)
  const peers: Record<string, string> = {}
  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    const direct = resolve(modules, name, 'package.json')
    let filename: string
    if (existsSync(direct)) {
      filename = direct
    } else {
      try {
        filename = bootRequire.resolve(name + '/package.json')
      } catch (error) {
        if (manifest.peerDependenciesMeta?.[name]?.optional) continue
        throw error
      }
    }
    const { version } = z
      .object({ version: z.string() })
      .parse(JSON.parse(readFileSync(filename, 'utf8')))
    assert.equal(semver.satisfies(version, range), true, name + '@' + version + ' outside ' + range)
    peers[name] = version
  }
  results.push({ dsh, negative, peers })
}
console.log(JSON.stringify({ sha256, engines: manifest.engines.dsh, results }, null, 2))
