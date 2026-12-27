import { deepStrictEqual, equal, match, ok } from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'

const root = resolve(import.meta.dirname, '..')
const name = 'dsh-swarmbeat'
const manifest = z.object({ name: z.literal(name), version: z.string() }).passthrough()
const readPackage = (path: string) =>
  manifest.parse(JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')))
const pkg = readPackage(root)
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const commit = git('rev-parse', 'HEAD')
const gitSpec = `git+${pathToFileURL(root).href}#${commit}`
const cli = process.env['DSH_BIN'] ? resolve(process.env['DSH_BIN']) : 'dsh'
const archivePath = process.argv.slice(2).find((arg) => arg.endsWith('.tgz'))
ok(archivePath, 'Supply the local .tgz produced by pnpm pack')
const archive = readFileSync(archivePath)
const digest = (algorithm: string) => createHash(algorithm).update(archive)
const integrity = 'sha512-' + digest('sha512').digest('base64')
const run = promisify(execFile)
const pnpm = execFileSync('pnpm', ['-v'], { encoding: 'utf8' }).trim()
const profile = z.object({
  dependencies: z.record(z.string(), z.string()).optional(),
  dsh: z.object({ profile: z.object({ bundles: z.array(z.string()) }) }),
})
const boot = z.object({ entries: z.array(z.object({ id: z.string(), url: z.string() })) })

async function verifyWeb(binary: string, cwd: string, env: NodeJS.ProcessEnv, installed: boolean) {
  const server = spawn(binary, ['web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd,
    env,
  })
  const closed = once(server, 'close')
  let logs = ''
  const timer = setTimeout(() => server.kill('SIGKILL'), 45000)
  try {
    const entry = await new Promise<URL>((accept, reject) => {
      const read = (chunk: Buffer) => {
        logs += chunk.toString()
        const url = logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+(?=\s)/)?.[0]
        if (url) accept(new URL(url))
      }
      server.stdout.on('data', read)
      server.stderr.on('data', read)
      server.once('error', reject)
      server.once('close', () => reject(new Error(logs.replace(/token=\S+/g, 'token=[redacted]'))))
    })
    const handshake = await fetch(entry, { redirect: 'manual' })
    const cookie = handshake.headers
      .getSetCookie()
      .map((item) => item.split(';')[0])
      .join('; ')
    ok(cookie, 'Web session cookie missing')
    const get = (path: string) => {
      const url = new URL(path, entry)
      equal(url.origin, entry.origin)
      return fetch(url, {
        headers: { cookie },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
    }
    const html = await (await get('/')).text()
    const json = html.match(/globalThis\["__DSH_BOOT__"\]\s*=\s*([^<]+)/)?.[1]
    ok(json, 'DSH did not inject a client roster')
    const clients = boot.parse(JSON.parse(json)).entries.filter((item) => item.id === name)
    equal(clients.length, installed ? 1 : 0)
    const probe = await get('/api/agy-swarm/snapshot?swarmId=verify')
    equal(probe.status, 404)
    const body = await probe.text()
    if (installed) {
      deepStrictEqual(JSON.parse(body), { error: 'swarm verify not found' })
      const [client] = clients
      ok(client)
      const bundle = await get(client.url)
      equal(bundle.status, 200)
      match(await bundle.text(), /__ModuleLoader__\.load\(\{id:[`'"]dsh-swarmbeat[`'"]/)
    } else {
      ok(!body.includes('swarm verify not found'), 'Swarm HTTP route survived uninstall')
    }
  } finally {
    server.kill('SIGTERM')
    await closed
    clearTimeout(timer)
  }
}

interface Source {
  label: string
  spec: string
  expected: string
  binary?: string
  registry?: string
}

async function verifySource({ label, spec, expected, binary = cli, registry }: Source) {
  const cwd = mkdtempSync(join(tmpdir(), 'swarmbeat-install-'))
  const home = join(cwd, '.dsh')
  const dir = join(home, 'profiles/web')
  const env = {
    HOME: cwd,
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(cwd, '.agents'),
    PATH: process.env['PATH'],
  }
  const plugin = (...args: string[]) =>
    run(binary, ['plugin', '--profile', 'web', ...args], { cwd, env, timeout: 180000 })
  const state = () => profile.parse(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')))
  const bundle = join(dir, 'node_modules', name)
  try {
    const version = (await run(binary, ['--version'], { cwd, env })).stdout.trim()
    console.log(`Testing ${label} with DSH ${version}`)
    if (spec === gitSpec) {
      equal(git('ls-tree', '--name-only', commit, 'lib', 'node_modules'), '')
      const denied = await plugin('add', spec).then(
        () => '',
        (error: unknown) => {
          const output = z.object({ stdout: z.string(), stderr: z.string() }).parse(error)
          return output.stdout + output.stderr
        },
      )
      match(denied, /ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED/)
      const key = `${name}@${gitSpec}`
      ok(denied.replace(/\r?\n[ \t]+/g, '').includes(key), 'Unexpected Git approval key')
      appendFileSync(
        join(dir, 'pnpm-workspace.yaml'),
        `\nallowBuilds:\n  ${JSON.stringify(key)}: true\n`,
      )
    }
    const result = await plugin(
      'add',
      spec,
      ...(registry ? ['--save-exact', `--registry=${registry}`] : []),
    )
    if (spec === gitSpec) match(result.stdout + result.stderr, /prepare/)
    const installed = state()
    equal(installed.dependencies?.[name], expected)
    equal(installed.dsh.profile.bundles.filter((item) => item === name).length, 1)
    equal(readPackage(bundle).version, pkg.version)
    if (registry) ok(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8').includes(integrity))
    await verifyWeb(binary, cwd, env, true)
    await plugin('remove', name)
    equal(state().dependencies?.[name], undefined)
    ok(!state().dsh.profile.bundles.includes(name))
    await verifyWeb(binary, cwd, env, false)
    if (existsSync(bundle)) {
      equal(expected, 'link:' + root)
      ok(pnpm.startsWith('11.') && lstatSync(bundle).isSymbolicLink())
      equal(realpathSync(bundle), root)
      console.log('NOTE pnpm 11 left an inactive directory link in the temporary profile')
    }
    console.log(`PASS ${label} · ${name}@${pkg.version} · host, client module, remove, restart`)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

let metadataHits = 0
let downloads = 0
const metadataRoutes = new Set([
  '/@deepseek-ai%2fschemastery',
  '/@deepseek-ai%2fcosmokit',
  '/@standard-schema%2fspec',
])
const dependencyList = z.object({
  dependencies: z.record(z.string(), z.unknown()).optional(),
  optionalDependencies: z.record(z.string(), z.unknown()).optional(),
})
function includeDependencies(entry: unknown) {
  const { dependencies, optionalDependencies } = dependencyList.parse(entry)
  for (const [id, child] of Object.entries({ ...dependencies, ...optionalDependencies })) {
    metadataRoutes.add('/' + id.replace('/', '%2f').toLowerCase())
    includeDependencies(child)
  }
}
const installed = execFileSync('pnpm', ['list', '--prod', '--depth', 'Infinity', '--json'], {
  cwd: root,
  encoding: 'utf8',
})
includeDependencies(z.array(dependencyList).parse(JSON.parse(installed))[0])
const archiveRoute = `/${name}/-/${name}-${pkg.version}.tgz`
const registry = createServer((request, response) => {
  const route = request.url ?? ''
  if (route === archiveRoute) {
    downloads++
    response.writeHead(200, { 'content-type': 'application/octet-stream' })
    response.end(archive)
  } else if (route === '/' + name) {
    metadataHits++
    const version = pkg.version
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        name,
        'dist-tags': { latest: version },
        time: { [version]: '2025-01-01T00:00:00.000Z' },
        versions: { [version]: { ...pkg, dist: { integrity, tarball: origin + archiveRoute } } },
      }),
    )
  } else if (metadataRoutes.has(route.toLowerCase())) {
    response.writeHead(302, { location: 'https://registry.npmjs.org' + route })
    response.end()
  } else {
    response.writeHead(404)
    response.end()
  }
})
registry.listen(0, '127.0.0.1')
await once(registry, 'listening')
const address = registry.address()
ok(address && typeof address === 'object')
const origin = `http://127.0.0.1:${address.port}`
try {
  console.log(`${process.platform}/${process.arch} · Node ${process.version} · pnpm ${pnpm}`)
  console.log(`Git ${commit} · archive SHA-256 ${digest('sha256').digest('hex')}`)
  await verifySource({
    label: 'registry',
    spec: `${name}@${pkg.version}`,
    expected: pkg.version,
    registry: origin,
  })
  ok(metadataHits > 0 && downloads > 0)
  const previous = downloads
  await verifySource({
    label: 'HTTP',
    spec: origin + archiveRoute,
    expected: origin + archiveRoute,
  })
  ok(downloads > previous)
  await verifySource({
    label: 'archive',
    spec: resolve(archivePath),
    expected: 'file:' + resolve(archivePath),
  })
  const directory = { label: 'directory', spec: root, expected: 'link:' + root }
  await verifySource(directory)
  const repo = process.env['DSH_REPO_DIR']
  if (repo)
    await verifySource({
      ...directory,
      label: 'source DSH + directory',
      binary: resolve(repo, 'apps/cli/lib/bin.js'),
    })
  else console.log('SKIP source DSH · DSH_REPO_DIR unset')
  await verifySource({ label: 'Git', spec: gitSpec, expected: gitSpec })
} finally {
  registry.close()
}
