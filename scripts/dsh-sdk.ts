import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const SDK_LINES = ['03', '04'] as const
export type SdkLine = (typeof SDK_LINES)[number]

interface SdkTarget {
  readonly version: string
  readonly contract: string
  readonly paths: Record<string, string[]>
  readonly roots: ReadonlyMap<string, string>
}

interface PackageMetadata {
  readonly name: string
  readonly version: string
  readonly types?: string
  readonly exports?: Record<string, { readonly types?: string } | string>
}

function readPackage(dir: string): PackageMetadata {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageMetadata
}

function declaration(dir: string, path: string): string {
  const file = resolve(dir, path)
  if (!file.endsWith('.d.ts') || !existsSync(file)) {
    throw new Error(`Missing SDK declaration ${file}`)
  }
  return realpathSync(file)
}

export function loadSdkTarget(line: SdkLine, external?: string): SdkTarget {
  const workspace = resolve('types', 'dsh-' + line)
  const { devDependencies } = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8')) as {
    readonly devDependencies: Record<string, string>
  }
  const agent = '@deepseek-ai/dsh-agent'
  const version = devDependencies[agent]
  if (!version?.startsWith(`0.${Number(line)}.`)) throw new Error(`Invalid SDK pin in ${workspace}`)
  const local = join(workspace, 'node_modules')
  const base = external === undefined ? local : resolve(external)
  const paths: Record<string, string[]> = {}
  const roots = new Map<string, string>()
  for (const name of new Set([agent, ...Object.keys(devDependencies)])) {
    let dir = join(base, name)
    if (
      name === '@deepseek-ai/dsh-client-store' &&
      !existsSync(dir) &&
      existsSync(join(base, '@deepseek-ai/dsh/package.json'))
    ) {
      dir = join(local, name)
      process.stdout.write(`DSH ${version} CLI uses the pinned client store from ${dir}\n`)
    }
    const pkg = readPackage(dir)
    const expected = name.startsWith('@deepseek-ai/dsh-') ? version : devDependencies[name]
    if (pkg.name !== name || pkg.version !== expected) {
      throw new Error(
        `Expected ${name}@${expected}, found ${pkg.name}@${pkg.version} under ${base}`,
      )
    }
    roots.set(name, realpathSync(dir))
    if (pkg.types !== undefined) paths[name] = [declaration(dir, pkg.types)]
    for (const [key, entry] of Object.entries(pkg.exports ?? {})) {
      if (key.includes('*') || typeof entry === 'string' || entry.types === undefined) continue
      paths[name + key.slice(1)] = [declaration(dir, entry.types)]
    }
    if (!paths[name]) throw new Error(`Missing declaration for ${name} under ${base}`)
  }
  return { version, contract: join(workspace, 'contract-check.ts'), paths, roots }
}

export function assertSdkSources(target: SdkTarget, files: readonly string[]): void {
  const seen = new Set<string>()
  for (const file of files) {
    const match = /^(.*\/node_modules\/(@deepseek-ai\/[^/]+))\//.exec(file.replaceAll('\\', '/'))
    const dir = match?.[1]
    const name = match?.[2]
    if (!dir || !name || seen.has(dir)) continue
    seen.add(dir)
    const root = target.roots.get(name)
    if (root !== undefined && realpathSync(dir) !== root) {
      throw new Error(`Unexpected ${name} declaration outside the selected SDK in ${dir}`)
    }
    if (name.startsWith('@deepseek-ai/dsh-') && readPackage(dir).version !== target.version) {
      throw new Error(`Mixed DSH ${target.version} SDK with ${dir}`)
    }
  }
}
