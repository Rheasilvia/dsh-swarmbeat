import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'

function runTsc(tsconfigPath: string, label: string): void {
  const tscBin = resolve(process.cwd(), 'node_modules/.bin/tsc')
  const result = spawnSync(tscBin, ['--noEmit', '-p', tsconfigPath], {
    stdio: 'inherit',
  })
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${String(result.status ?? 1)}`)
  }
}

function collectScopedDeclarationPaths(sdkRoot: string): Record<string, readonly string[]> {
  const scopeDir = join(sdkRoot, '@deepseek-ai')
  if (!existsSync(scopeDir)) {
    throw new Error(`Expected @deepseek-ai packages under ${sdkRoot}`)
  }
  const mapped: Record<string, readonly string[]> = {}
  for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const pkgDir = join(scopeDir, entry.name)
    const pkgName = `@deepseek-ai/${entry.name}`
    const pkgJsonPath = join(pkgDir, 'package.json')
    if (!existsSync(pkgJsonPath)) continue
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
      readonly types?: string
      readonly exports?: Record<string, unknown>
    }
    const resolveExportTypes = (target: unknown): string | undefined => {
      if (typeof target === 'string') return target
      if (typeof target === 'object' && target !== null) {
        const record = target as Record<string, unknown>
        for (const key of ['types', 'import', 'default']) {
          const resolved = resolveExportTypes(record[key])
          if (resolved !== undefined) return resolved
        }
      }
      return undefined
    }
    const exportsMap = pkgJson.exports
    if (typeof exportsMap === 'object' && exportsMap !== null) {
      for (const [subpath, target] of Object.entries(exportsMap)) {
        const rel = resolveExportTypes(target)
        if (rel === undefined || !rel.endsWith('.d.ts')) continue
        const full = resolve(pkgDir, rel)
        if (!existsSync(full)) continue
        if (subpath === '.') {
          mapped[pkgName] = [full]
        } else if (subpath.startsWith('./') && !subpath.includes('*')) {
          mapped[`${pkgName}/${subpath.slice(2)}`] = [full]
        }
      }
    }
    if (mapped[pkgName] === undefined && typeof pkgJson.types === 'string') {
      const full = resolve(pkgDir, pkgJson.types)
      if (existsSync(full)) mapped[pkgName] = [full]
    }
  }
  return mapped
}

function buildRealDsh04OverridePaths(sdkRoot: string): Record<string, readonly string[]> {
  const mapped = collectScopedDeclarationPaths(sdkRoot)
  for (const required of [
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-session-data',
    '@deepseek-ai/dsh-working-directory',
    '@deepseek-ai/dsh-exec-host-policy',
    '@deepseek-ai/dsh-sandbox-policy',
  ]) {
    if (mapped[required] === undefined) {
      throw new Error(`Missing DSH 0.4 declaration for ${required} under ${sdkRoot}`)
    }
  }
  return mapped
}

function runAgainstRealDsh04Sdk(sdkRoot: string): void {
  const baseConfig = JSON.parse(
    readFileSync(resolve(process.cwd(), 'tsconfig.dsh04.json'), 'utf8'),
  ) as {
    readonly compilerOptions?: { readonly paths?: Record<string, readonly string[]> }
    readonly include?: readonly string[]
    readonly exclude?: readonly string[]
  }
  const scratchParent = resolve(process.cwd(), '.scratch')
  mkdirSync(scratchParent, { recursive: true })
  const stageDir = mkdtempSync(join(scratchParent, 'typecheck-dsh04-'))
  try {
    const basePaths = baseConfig.compilerOptions?.paths ?? {}
    const remappedPaths: Record<string, readonly string[]> = {}
    for (const [key, targets] of Object.entries(basePaths)) {
      remappedPaths[key] = targets.map((target) => resolve(process.cwd(), target))
    }
    const localFallbackPaths = collectScopedDeclarationPaths(resolve(process.cwd(), 'node_modules'))
    const mergedPaths = {
      ...remappedPaths,
      ...localFallbackPaths,
      ...buildRealDsh04OverridePaths(resolve(sdkRoot)),
    }
    const tempConfigPath = join(stageDir, 'tsconfig.real-dsh04.json')
    writeFileSync(
      tempConfigPath,
      JSON.stringify(
        {
          extends: resolve(process.cwd(), 'tsconfig.json'),
          compilerOptions: {
            paths: mergedPaths,
          },
          exclude: (baseConfig.exclude ?? []).map((pattern) =>
            pattern.startsWith('**/') ? pattern : resolve(process.cwd(), pattern),
          ),
          include: [
            resolve(process.cwd(), 'src/*.d.ts'),
            resolve(process.cwd(), 'src/shared/**/*.ts'),
            resolve(process.cwd(), 'src/host/**/*.ts'),
            resolve(process.cwd(), 'src/client/**/*.ts'),
            resolve(process.cwd(), 'src/client/**/*.tsx'),
            resolve(process.cwd(), 'src/tools.ts'),
            resolve(process.cwd(), 'src/commands.ts'),
            resolve(process.cwd(), 'types/dsh-04/contract-check.ts'),
          ],
        },
        null,
        2,
      ),
      'utf8',
    )
    runTsc(tempConfigPath, `DSH 0.4 real SDK typecheck (${sdkRoot})`)
  } finally {
    rmSync(stageDir, { recursive: true, force: true })
  }
}

function main(): void {
  const args = process.argv.slice(2)
  const flagIndex = args.indexOf('--dsh04-sdk')
  const cliSdkRoot = flagIndex >= 0 ? args[flagIndex + 1] : undefined
  const envSdkRoot = process.env['DSH_04_SDK_ROOT']
  const realSdkRoot = cliSdkRoot ?? envSdkRoot

  runTsc(resolve(process.cwd(), 'tsconfig.json'), 'DSH 0.3 SDK + shared typecheck')
  runTsc(resolve(process.cwd(), 'tsconfig.dsh04.json'), 'DSH 0.4 SDK + shared typecheck')
  if (realSdkRoot !== undefined && realSdkRoot.length > 0) {
    runAgainstRealDsh04Sdk(realSdkRoot)
  }
}

try {
  main()
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
