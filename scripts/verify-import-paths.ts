import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export interface ImportPathViolation {
  readonly file: string
  readonly line: number
  readonly rule: 'no-deep-relative-import' | 'no-client-parent-relative-import'
  readonly specifier: string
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
const TS_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs'] as const

function toPosix(pathValue: string): string {
  return pathValue.replaceAll('\\', '/')
}

function collectFiles(currentDir: string, extensions: readonly string[], out: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        collectFiles(fullPath, extensions, out)
      }
      continue
    }
    if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
      out.push(fullPath)
    }
  }
}

function isDeepRelative(specifier: string): boolean {
  return specifier === '../..' || specifier.startsWith('../../')
}

function isParentRelative(specifier: string): boolean {
  return specifier === '..' || specifier.startsWith('../')
}

function isClientOrPlayground(relPosix: string): boolean {
  return relPosix.startsWith('src/client/') || relPosix.startsWith('playground/')
}

function checkSpecifier(
  relPosix: string,
  line: number,
  specifier: string,
): ImportPathViolation | null {
  if (isDeepRelative(specifier)) {
    return {
      file: relPosix,
      line,
      rule: 'no-deep-relative-import',
      specifier,
      detail: `Replace deep relative path ${JSON.stringify(specifier)} with an @ alias (@shared, @host/*, @client/*, @playground/*, @scripts/*, or @fixtures/*).`,
    }
  }
  if (isClientOrPlayground(relPosix) && isParentRelative(specifier)) {
    return {
      file: relPosix,
      line,
      rule: 'no-client-parent-relative-import',
      specifier,
      detail: `Replace parent relative path ${JSON.stringify(specifier)} with @shared, @client/{domain,state,hooks,components,features,dsh}/*, @playground/*, or @fixtures/*.`,
    }
  }
  return null
}

function scriptKindFor(relPosix: string): ts.ScriptKind {
  if (relPosix.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (relPosix.endsWith('.ts')) return ts.ScriptKind.TS
  return ts.ScriptKind.JS
}

export function auditTsImportPaths(relPosix: string, source: string): ImportPathViolation[] {
  const violations: ImportPathViolation[] = []
  const sf = ts.createSourceFile(
    relPosix,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(relPosix),
  )

  const record = (node: ts.Node, specifier: string): void => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
    const hit = checkSpecifier(relPosix, line, specifier)
    if (hit !== null) violations.push(hit)
  }

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier, node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0]
      if (
        firstArg !== undefined &&
        ts.isStringLiteralLike(firstArg) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      ) {
        record(firstArg, firstArg.text)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return violations
}

function lineNumberAt(content: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < content.length; index++) {
    if (content.charCodeAt(index) === 10) line++
  }
  return line
}

export function auditCssImportPaths(relPosix: string, source: string): ImportPathViolation[] {
  const violations: ImportPathViolation[] = []
  const patterns = [
    /@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/gu,
    /\burl\(\s*['"]?([^'")\s]+)['"]?\s*\)/gu,
  ] as const
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1]
      if (specifier === undefined) continue
      const hit = checkSpecifier(relPosix, lineNumberAt(source, match.index), specifier)
      if (hit !== null) violations.push(hit)
    }
  }
  return violations
}

export function auditImportPaths(rootDir: string): {
  readonly codeChecked: number
  readonly cssChecked: number
  readonly violations: readonly ImportPathViolation[]
} {
  const codeFiles: string[] = []
  const cssFiles: string[] = []
  for (const rootName of SCAN_ROOTS) {
    const rootPath = join(rootDir, rootName)
    if (!existsSync(rootPath)) continue
    collectFiles(rootPath, TS_EXTENSIONS, codeFiles)
    collectFiles(rootPath, ['.css'], cssFiles)
  }
  codeFiles.sort()
  cssFiles.sort()

  const violations: ImportPathViolation[] = []
  for (const fullPath of codeFiles) {
    const relPosix = toPosix(relative(rootDir, fullPath))
    violations.push(...auditTsImportPaths(relPosix, readFileSync(fullPath, 'utf8')))
  }
  for (const fullPath of cssFiles) {
    const relPosix = toPosix(relative(rootDir, fullPath))
    violations.push(...auditCssImportPaths(relPosix, readFileSync(fullPath, 'utf8')))
  }

  return {
    codeChecked: codeFiles.length,
    cssChecked: cssFiles.length,
    violations,
  }
}

function main(): void {
  const { codeChecked, cssChecked, violations } = auditImportPaths(process.cwd())
  if (violations.length > 0) {
    for (const violation of violations) {
      process.stderr.write(
        `${violation.file}:${String(violation.line)} [${violation.rule}]: ${violation.detail}\n`,
      )
    }
    process.exitCode = 1
    return
  }
  process.stdout.write(
    `verify:import-paths passed (${String(codeChecked)} code + ${String(cssChecked)} CSS files checked, 0 violations)\n`,
  )
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
