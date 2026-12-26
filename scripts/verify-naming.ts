import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'

interface NamingViolation {
  readonly file: string
  readonly rule: string
  readonly detail: string
}

const SCAN_ROOTS = ['src', 'playground', 'scripts', 'tests'] as const
const SKIP_DIRS = new Set([
  'node_modules',
  'lib',
  'dist',
  'coverage',
  '.git',
  '.scratch',
  '.husky',
  '.dsh-dev',
  '.venv',
  '__pycache__',
  '.pytest_cache',
])

const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/
const HOOK_CAMEL_CASE = /^use[A-Z][A-Za-z0-9]*$/

const LOWERCASE_TSX_ALLOWLIST = new Set(['playground/brand.tsx', 'playground/src/main.tsx'])

function toPosix(relPath: string): string {
  return relPath.replaceAll('\\', '/')
}

function shouldSkipDirectory(relPosix: string, name: string): boolean {
  if (SKIP_DIRS.has(name)) return true
  if (relPosix === 'tests/fixtures' || relPosix.startsWith('tests/fixtures/')) return true
  return false
}

function collectTargetFiles(rootDir: string, currentDir: string, out: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name)
    const relPosix = toPosix(relative(rootDir, fullPath))
    if (entry.isDirectory()) {
      if (!shouldSkipDirectory(relPosix, entry.name)) {
        collectTargetFiles(rootDir, fullPath, out)
      }
      continue
    }
    if (!entry.isFile()) continue
    if (
      entry.name.endsWith('.ts') ||
      entry.name.endsWith('.tsx') ||
      entry.name.endsWith('.css') ||
      (relPosix.startsWith('src/host/agent/prompts/') && entry.name.endsWith('.md')) ||
      (relPosix.startsWith('src/host/agent/skills/') && entry.name.endsWith('.md')) ||
      (relPosix.startsWith('src/host/agent/tools/') && entry.name.endsWith('.json'))
    ) {
      out.push(fullPath)
    }
  }
}

function stripMultiSuffix(name: string): { readonly stem: string; readonly suffix: string } {
  for (const suffix of ['.test.tsx', '.test.ts', '.module.css', '.d.mts', '.d.ts', '.config.ts']) {
    if (name.endsWith(suffix)) {
      return { stem: name.slice(0, -suffix.length), suffix }
    }
  }
  const dot = name.lastIndexOf('.')
  if (dot <= 0) {
    return { stem: name, suffix: '' }
  }
  return { stem: name.slice(0, dot), suffix: name.slice(dot) }
}

function isHookFile(relPosix: string, stem: string): boolean {
  if (relPosix.startsWith('src/client/hooks/')) return true
  return relPosix.startsWith('src/client/features/') && stem.startsWith('use')
}

function checkFilenameCase(fullPath: string, relPosix: string): NamingViolation | null {
  const fileName = basename(fullPath)
  if (fileName === 'vitest.client.setup.ts') return null
  const { stem, suffix } = stripMultiSuffix(fileName)

  if (
    suffix === '.test.ts' ||
    suffix === '.test.tsx' ||
    suffix === '.d.ts' ||
    suffix === '.d.mts'
  ) {
    return KEBAB_CASE.test(stem)
      ? null
      : {
          file: relPosix,
          rule: 'filename-case',
          detail: `expected kebab-case stem for ${suffix}, got ${JSON.stringify(stem)}`,
        }
  }

  if (suffix === '.tsx') {
    if (LOWERCASE_TSX_ALLOWLIST.has(relPosix)) return null
    return PASCAL_CASE.test(stem)
      ? null
      : {
          file: relPosix,
          rule: 'filename-case',
          detail: `expected PascalCase for TSX view, got ${JSON.stringify(stem)}`,
        }
  }

  if (suffix === '.module.css') {
    const hasSiblingComponent = existsSync(join(dirname(fullPath), `${stem}.tsx`))
    const valid = hasSiblingComponent ? PASCAL_CASE.test(stem) : KEBAB_CASE.test(stem)
    if (valid) return null
    return {
      file: relPosix,
      rule: 'filename-case',
      detail: hasSiblingComponent
        ? `expected PascalCase CSS module matching ${stem}.tsx`
        : `expected kebab-case standalone CSS module, got ${JSON.stringify(stem)}`,
    }
  }

  if (suffix === '.css' || suffix === '.md' || suffix === '.json') {
    if (
      suffix === '.md' &&
      relPosix.startsWith('src/host/agent/skills/') &&
      fileName === 'SKILL.md'
    ) {
      return null
    }
    return KEBAB_CASE.test(stem)
      ? null
      : {
          file: relPosix,
          rule: 'filename-case',
          detail: `expected kebab-case for ${suffix}, got ${JSON.stringify(stem)}`,
        }
  }

  if (suffix === '.ts') {
    if (isHookFile(relPosix, stem)) {
      return HOOK_CAMEL_CASE.test(stem)
        ? null
        : {
            file: relPosix,
            rule: 'filename-case',
            detail: `expected useCamelCase hook filename, got ${JSON.stringify(stem)}`,
          }
    }
    return KEBAB_CASE.test(stem)
      ? null
      : {
          file: relPosix,
          rule: 'filename-case',
          detail: `expected kebab-case for TS module, got ${JSON.stringify(stem)}`,
        }
  }

  return null
}

function checkDirectoryStutter(fullPath: string, relPosix: string): NamingViolation | null {
  if (
    !relPosix.startsWith('src/host/') &&
    !relPosix.startsWith('src/shared/') &&
    !relPosix.startsWith('src/client/') &&
    !relPosix.startsWith('playground/')
  ) {
    return null
  }
  const { stem, suffix } = stripMultiSuffix(basename(fullPath))
  if (suffix !== '.ts' && suffix !== '.md') {
    return null
  }
  const parentDir = dirname(fullPath)
  const dir = basename(parentDir)
  if (stem === dir) {
    return null
  }
  const tokens = new Map<string, string>()
  const addToken = (name: string, label: string): void => {
    if (name.length < 3) return
    if (!tokens.has(name)) tokens.set(name, label)
    if (name.endsWith('s') && name.length > 3) {
      const singular = name.slice(0, -1)
      if (singular.length >= 3 && !tokens.has(singular)) {
        tokens.set(singular, label)
      }
    }
  }
  addToken(dir, dir)
  if (dir === 'src') {
    const grandDir = basename(dirname(parentDir))
    if (grandDir.length > 0 && grandDir !== '.') {
      addToken(grandDir, `${grandDir}/${dir}`)
    }
  }
  for (const [token, dirLabel] of tokens) {
    if (stem.startsWith(`${token}-`) || stem.endsWith(`-${token}`)) {
      return {
        file: relPosix,
        rule: 'no-directory-stutter',
        detail: `filename ${JSON.stringify(basename(fullPath))} repeats parent directory ${JSON.stringify(dirLabel)}`,
      }
    }
  }
  return null
}

function main(): void {
  const rootDir = process.cwd()
  const files: string[] = []
  for (const rootName of SCAN_ROOTS) {
    const rootPath = join(rootDir, rootName)
    if (existsSync(rootPath)) {
      collectTargetFiles(rootDir, rootPath, files)
    }
  }
  for (const rootEntry of readdirSync(rootDir, { withFileTypes: true })) {
    if (rootEntry.isFile() && rootEntry.name.endsWith('.ts')) {
      files.push(join(rootDir, rootEntry.name))
    }
  }
  files.sort()

  const violations: NamingViolation[] = []
  for (const fullPath of files) {
    const relPosix = toPosix(relative(rootDir, fullPath))
    const casingViolation = checkFilenameCase(fullPath, relPosix)
    if (casingViolation !== null) {
      violations.push(casingViolation)
    }
    const stutterViolation = checkDirectoryStutter(fullPath, relPosix)
    if (stutterViolation !== null) {
      violations.push(stutterViolation)
    }
  }

  if (violations.length > 0) {
    for (const violation of violations) {
      process.stderr.write(`${violation.file} [${violation.rule}]: ${violation.detail}\n`)
    }
    process.exitCode = 1
    return
  }

  process.stdout.write(
    `verify:naming passed (${String(files.length)} files checked, 0 violations)\n`,
  )
}

main()
