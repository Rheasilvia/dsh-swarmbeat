import { deepStrictEqual, strictEqual } from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { arch, platform, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { detectDshStorageBackend } from './environment.ts'

const require = createRequire(import.meta.url)
const semver = z
  .object({
    valid: z.function({ input: [z.string()], output: z.string().nullable() }),
    satisfies: z.function({
      input: [z.string(), z.string(), z.object({ includePrerelease: z.boolean() }).optional()],
      output: z.boolean(),
    }),
  })
  .parse(require('semver'))
const enginesDsh = z
  .object({ engines: z.object({ dsh: z.string() }) })
  .parse(JSON.parse(readFileSync('package.json', 'utf8'))).engines.dsh

const observation = z.object({
  commands: z.boolean(),
  subagents: z.boolean(),
  sessions: z.boolean(),
  connection: z.boolean(),
  core: z.boolean(),
  idle: z.boolean(),
})

const profileSchema = z.object({
  dsh: z.object({ profile: z.object({ bundles: z.array(z.string()) }) }),
  dependencies: z.record(z.string(), z.string()).optional(),
})
const templates = {
  headless: ['base', 'headless'],
  acp: ['base', 'acp-app'],
  sdk: ['base', 'sdk-app'],
  'sdk-minimal': ['sdk-minimal'],
  'sdk-preset': ['base', 'sdk-app', 'sdk-preset'],
  custom: ['base'],
}
type Profile = keyof typeof templates
const packageName = 'dsh-swarmbeat'
const [, , executable, tarball, revisionArg, hostRevisionArg] = process.argv
if (!executable || !tarball)
  throw new Error(
    'Usage: tsx tests/integration/dsh-profiles.ts CLI ARCHIVE [REVISION] [HOST_REVISION]',
  )
const cli = resolve(executable)
const archive = resolve(tarball)
const revision =
  revisionArg ??
  (existsSync('.git')
    ? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    : 'unspecified')
const hostRevision = hostRevisionArg ?? process.env['DSH_HOST_REVISION'] ?? 'unspecified'
const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
const root = mkdtempSync(join(tmpdir(), 'swarmbeat-profiles-'))

const model = createServer((request, response) => {
  request.resume()
  if (!request.url?.endsWith('/messages')) {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}')
    return
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const events = [
    {
      type: 'message_start',
      message: {
        id: 'test',
        model: 'deepseek-flash',
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'profile-ok' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  response.end(events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
})

function run(cwd: string, args: string[], input = '') {
  const address = model.address()
  if (!address || typeof address === 'string') throw new Error('Loopback model is unavailable')
  const env = {
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + address.port,
    DEEPSEEK_API_KEY: 'local-test-placeholder',
    PATH: process.env['PATH'],
    HOME: cwd,
    DSH_HOME: join(cwd, '.dsh'),
    DSH_TELEMETRY_DISABLED: '1',
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'),
  }
  return new Promise<{ code: number | string | null; stdout: string; stderr: string }>(
    (fulfill) => {
      const child = execFile(
        cli,
        args,
        { cwd, env, timeout: 60_000, killSignal: 'SIGKILL' },
        (error, stdout, stderr) => {
          const code = error ? (error.code ?? error.signal ?? null) : 0
          fulfill({ code, stdout, stderr: stderr.replaceAll(root, '<temp>') })
        },
      )
      child.stdin?.end(input)
    },
  )
}

function verifyProfile(cwd: string, profile: Profile, installed: boolean) {
  const directory = join(cwd, '.dsh', 'profiles', profile)
  const config = profileSchema.parse(
    JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')),
  )
  const bundles = templates[profile].map((suffix) => '@deepseek-ai/dsh-' + suffix)
  if (installed) bundles.push(packageName)
  deepStrictEqual(config.dsh.profile.bundles, bundles)
  strictEqual(config.dependencies?.[packageName], installed ? 'file:' + archive : undefined)
  const manifest = join(directory, 'node_modules', packageName, 'package.json')
  strictEqual(existsSync(manifest), installed)
  if (!installed) return
  return z
    .object({ name: z.literal(packageName), version: z.string() })
    .parse(JSON.parse(readFileSync(manifest, 'utf8'))).version
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function operation(profile: Profile) {
  if (profile === 'custom') return { input: '', expected: 'sessions=0' }
  if (profile === 'headless') return { input: '', expected: 'profile-ok' }
  const acp = profile === 'acp'
  const params = acp
    ? { protocolVersion: 1, clientCapabilities: {} }
    : { provider: 'deepseek-official', model: 'deepseek-flash', cwd: '.' }
  const input = JSON.stringify({ jsonrpc: '2.0', method: 'initialize', params, id: 1 }) + '\n'
  const result = acp
    ? z.object({
        agentInfo: z.object({ name: z.literal('deepseek-harness-acp') }),
        protocolVersion: z.literal(1),
      })
    : z.object({ serverInfo: z.object({ name: z.literal('deepseek-harness-sdk-runtime') }) })
  return { input, expected: z.object({ jsonrpc: z.literal('2.0'), id: z.literal(1), result }) }
}

async function launch(cwd: string, profile: Profile, installed: boolean) {
  const { input, expected } = operation(profile)
  const args = [profile, '--patch', 'observe.yml']
  if (profile === 'headless') args.push('Reply profile-ok')
  const { code, stdout, stderr } = await run(cwd, args, input)
  const raw = /^swarmbeat-ready (.+)$/m.exec(stderr)?.[1]
  const services = observation.safeParse(parseJson(raw ?? '')).data ?? null
  const response =
    typeof expected === 'string'
      ? stdout.trim() === expected
      : expected.safeParse(parseJson(stdout)).success
  const passed =
    code === 0 &&
    services?.sessions === true &&
    services.core === installed &&
    services.idle === installed &&
    response
  if (!passed) process.exitCode = 1
  return {
    ready: !!services,
    services,
    operation: response,
    output: response ? undefined : stdout.trim().slice(0, 512),
    exit: code,
    passed,
    diagnostics: stderr.replace(/^swarmbeat-ready .+$/m, '').trim(),
  }
}

async function inspect(profile: Profile) {
  const cwd = join(root, profile)
  mkdirSync(cwd)
  const observer = join(cwd, 'observer.ts')
  copyFileSync(new URL('./profile-observer.ts', import.meta.url), observer)
  writeFileSync(
    join(cwd, 'observe.yml'),
    `- insert:\n    - id: profile-probe\n      name: ${JSON.stringify(observer)}\n`,
  )
  const plugin = ['plugin', '--profile', profile]
  const add = await run(cwd, [...plugin, 'add', archive])
  if (add.code !== 0) {
    process.exitCode = 1
    return { install: false, diagnostics: add.stderr.trim() }
  }
  const pluginVersion = verifyProfile(cwd, profile, true)
  const loaded = await launch(cwd, profile, true)
  const storageBackend = detectDshStorageBackend(join(cwd, '.dsh'))
  const remove = await run(cwd, [...plugin, 'remove', packageName])
  if (remove.code !== 0) {
    process.exitCode = 1
    return {
      install: true,
      pluginVersion,
      storageBackend,
      loaded,
      remove: false,
      diagnostics: remove.stderr.trim(),
    }
  }
  verifyProfile(cwd, profile, false)
  const restored = await launch(cwd, profile, false)
  return { install: true, pluginVersion, storageBackend, loaded, remove: true, restored }
}

try {
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const identity = await run(root, ['--version'])
  strictEqual(identity.code, 0, identity.stderr)
  const version = identity.stdout.trim()
  strictEqual(
    semver.valid(version) !== null &&
      semver.satisfies(version, enginesDsh, { includePrerelease: true }),
    true,
    `Unsupported DSH runtime ${version} for engines.dsh=${enginesDsh}`,
  )
  const profiles: Profile[] = ['sdk-minimal', 'custom', 'sdk', 'acp', 'headless', 'sdk-preset']
  for (const profile of profiles) {
    const metadata = {
      version,
      revision,
      hostRevision,
      storageBackend: 'jsonl' as const,
      profile,
      sha256,
      platform: platform(),
      arch: arch(),
      node: process.version,
    }
    try {
      console.log(JSON.stringify({ ...metadata, ...(await inspect(profile)) }))
    } catch (error) {
      process.exitCode = 1
      console.log(JSON.stringify({ ...metadata, error: String(error) }))
    }
  }
} finally {
  model.close()
  rmSync(root, { recursive: true, force: true })
}
