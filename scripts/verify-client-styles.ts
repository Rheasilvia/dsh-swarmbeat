import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export interface ClientStyleViolation {
  readonly file: string
  readonly line: number
  readonly rule:
    | 'shared-css-before-local'
    | 'no-css-composes'
    | 'duplicate-primitive-rule'
    | 'no-direct-dsw-var'
    | 'no-raw-color-outside-tokens'
    | 'no-css-testid-selector'
  readonly detail: string
}

interface CssDeclaration {
  readonly prop: string
  readonly value: string
  readonly valueOffset: number
}

const TS_SCAN_ROOTS = ['src/client'] as const
const CSS_SCAN_ROOTS = ['src/client', 'playground'] as const
const SKIP_DIRS = new Set(['node_modules', 'lib', 'dist', 'coverage', '.git', '.venv'])
const SHARED_CSS_FILES = new Set(['tokens.module.css', 'primitives.module.css'])
const MASK_IMAGE_PROPS = new Set(['mask-image', '-webkit-mask-image'])
const ALLOWED_MASK_HEX = new Set(['#000', '#000000'])

const PRIMITIVE_SIGNATURES: ReadonlyMap<
  string,
  { readonly name: string; readonly focusVisibleOnly?: boolean }
> = new Map([
  ['align-items: center; display: flex', { name: 'row' }],
  ['align-items: center; display: flex; flex-wrap: wrap', { name: 'rowWrap' }],
  ['display: flex; flex-direction: column', { name: 'col' }],
  ['align-items: center; display: inline-flex', { name: 'inlineRow' }],
  ['overflow: hidden; text-overflow: ellipsis; white-space: nowrap', { name: 'ellipsis' }],
  [
    'outline-offset: 2px; outline: 2px solid var(--swarm-accent)',
    { name: 'focusRing', focusVisibleOnly: true },
  ],
  [
    'outline-offset: 1px; outline: 2px solid var(--swarm-accent)',
    { name: 'focusRingTight', focusVisibleOnly: true },
  ],
  [
    'outline-offset: -2px; outline: 2px solid var(--swarm-accent)',
    { name: 'focusRingInset', focusVisibleOnly: true },
  ],
  [
    'border: 0; clip: rect(0, 0, 0, 0); height: 1px; margin: -1px; overflow: hidden; padding: 0; position: absolute; white-space: nowrap; width: 1px',
    { name: 'srOnly' },
  ],
])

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

function isSharedCssSpecifier(specifier: string): boolean {
  const lastSlash = specifier.lastIndexOf('/')
  const fileName = lastSlash >= 0 ? specifier.slice(lastSlash + 1) : specifier
  return SHARED_CSS_FILES.has(fileName)
}

function recommendedSharedPath(relPosix: string, fileName: string): string {
  return relPosix.startsWith('src/client/components/')
    ? `./${fileName}`
    : `@client/components/${fileName}`
}

export function auditClientStyleImports(relPosix: string, source: string): ClientStyleViolation[] {
  const violations: ClientStyleViolation[] = []
  const kind = relPosix.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(relPosix, source, ts.ScriptTarget.Latest, true, kind)
  let firstLocalCss: { readonly line: number; readonly specifier: string } | null = null

  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) {
      continue
    }
    const specifier = stmt.moduleSpecifier.text
    if (!specifier.endsWith('.module.css')) {
      continue
    }
    const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1
    if (isSharedCssSpecifier(specifier)) {
      if (firstLocalCss !== null) {
        const lastSlash = specifier.lastIndexOf('/')
        const sharedName = lastSlash >= 0 ? specifier.slice(lastSlash + 1) : specifier
        violations.push({
          file: relPosix,
          line,
          rule: 'shared-css-before-local',
          detail: `Import ${JSON.stringify(recommendedSharedPath(relPosix, sharedName))} BEFORE local ${JSON.stringify(firstLocalCss.specifier)} (line ${String(firstLocalCss.line)}) so local overrides win in both Vite and tsdown.`,
        })
      }
      continue
    }
    if (firstLocalCss === null) {
      firstLocalCss = { line, specifier }
    }
  }

  return violations
}

function lineNumberAt(content: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < content.length; index++) {
    if (content.charCodeAt(index) === 10) line++
  }
  return line
}

function normalizeDeclarations(body: string): string {
  return body
    .split(';')
    .map((decl) => decl.trim().replace(/\s+/gu, ' '))
    .filter((decl) => decl.length > 0)
    .sort()
    .join('; ')
}

function scanCssDeclarations(source: string): CssDeclaration[] {
  const declarations: CssDeclaration[] = []
  let braceDepth = 0
  let parenDepth = 0
  let quote: string | null = null
  let stmtStart = 0
  let colonOffset = -1

  const flush = (endOffset: number): void => {
    if (braceDepth > 0 && colonOffset > stmtStart) {
      const prop = source.slice(stmtStart, colonOffset).trim().toLowerCase()
      if (/^(?:--|-?[a-z])[a-z0-9-]*$/u.test(prop)) {
        declarations.push({
          prop,
          value: source.slice(colonOffset + 1, endOffset),
          valueOffset: colonOffset + 1,
        })
      }
    }
    stmtStart = endOffset + 1
    colonOffset = -1
  }

  for (let index = 0; index < source.length; index++) {
    const ch = source[index]
    if (quote !== null) {
      if (ch === '\\') {
        index++
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '(') {
      parenDepth++
      continue
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--
      continue
    }
    if (parenDepth > 0) continue

    if (ch === '{') {
      braceDepth++
      stmtStart = index + 1
      colonOffset = -1
      continue
    }
    if (ch === '}') {
      flush(index)
      if (braceDepth > 0) braceDepth--
      stmtStart = index + 1
      colonOffset = -1
      continue
    }
    if (ch === ';') {
      flush(index)
      continue
    }
    if (ch === ':' && braceDepth > 0 && colonOffset === -1) {
      colonOffset = index
    }
  }

  return declarations
}

function maskStringsAndUrls(value: string): string {
  const withoutStrings = value.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu, (match) =>
    match.replace(/[^\n]/gu, ' '),
  )
  return withoutStrings.replace(/\burl\s*\([^)]*\)/giu, (match) => match.replace(/[^\n]/gu, ' '))
}

export function auditClientCssSource(relPosix: string, source: string): ClientStyleViolation[] {
  const violations: ClientStyleViolation[] = []
  const composesPattern = /(^|[;{\s])composes\s*:/gu
  for (const match of source.matchAll(composesPattern)) {
    const offset = match.index + (match[1]?.length ?? 0)
    violations.push({
      file: relPosix,
      line: lineNumberAt(source, offset),
      rule: 'no-css-composes',
      detail:
        'CSS "composes:" is not serialized by tsdown. Import "@client/components/primitives.module.css" before local "*.module.css" and combine classes with cx() from "@client/components/class-names".',
    })
  }

  for (const match of source.matchAll(/\[\s*data-testid\b/gu)) {
    violations.push({
      file: relPosix,
      line: lineNumberAt(source, match.index),
      rule: 'no-css-testid-selector',
      detail:
        'Do not target [data-testid] in stylesheets. Use CSS Module classes or semantic data-* state attributes.',
    })
  }

  if (!relPosix.startsWith('src/client/') || relPosix.endsWith('/tokens.module.css')) {
    return violations
  }

  for (const decl of scanCssDeclarations(source)) {
    for (const match of decl.value.matchAll(/--dsw-[a-z0-9-]+/gu)) {
      violations.push({
        file: relPosix,
        line: lineNumberAt(source, decl.valueOffset + match.index),
        rule: 'no-direct-dsw-var',
        detail: `Map host token ${JSON.stringify(match[0])} once in "src/client/components/tokens.module.css" and consume a "--swarm-*" token in component stylesheets.`,
      })
    }

    const sanitizedValue = maskStringsAndUrls(decl.value)
    const isMaskImage = MASK_IMAGE_PROPS.has(decl.prop)
    for (const match of sanitizedValue.matchAll(
      /(?<![A-Za-z0-9_-])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/gu,
    )) {
      const hex = match[0].toLowerCase()
      if (isMaskImage && ALLOWED_MASK_HEX.has(hex)) continue
      violations.push({
        file: relPosix,
        line: lineNumberAt(source, decl.valueOffset + match.index),
        rule: 'no-raw-color-outside-tokens',
        detail: `Raw color ${JSON.stringify(match[0])} in "${decl.prop}" belongs in "src/client/components/tokens.module.css" as a semantic "--swarm-*" token.`,
      })
    }
    for (const match of sanitizedValue.matchAll(
      /(?<![A-Za-z0-9_-])(?:rgba?|hsla?|oklch|oklab|hwb)\s*\(/giu,
    )) {
      violations.push({
        file: relPosix,
        line: lineNumberAt(source, decl.valueOffset + match.index),
        rule: 'no-raw-color-outside-tokens',
        detail: `Raw color function "${match[0]}...)" in "${decl.prop}" belongs in "src/client/components/tokens.module.css" as a semantic "--swarm-*" token.`,
      })
    }
  }

  if (!relPosix.endsWith('.module.css') || relPosix.endsWith('/primitives.module.css')) {
    return violations
  }

  const rulePattern = /([^{}@]+)\{([^{}]+)\}/gu
  for (const match of source.matchAll(rulePattern)) {
    const selector = (match[1] ?? '').trim()
    const body = match[2] ?? ''
    if (!selector || selector.startsWith('@')) continue
    const signature = normalizeDeclarations(body)
    const matched = PRIMITIVE_SIGNATURES.get(signature)
    if (matched !== undefined) {
      if (
        matched.focusVisibleOnly &&
        (!selector.endsWith(':focus-visible') || selector.includes('::'))
      ) {
        continue
      }
      const primImport = recommendedSharedPath(relPosix, 'primitives.module.css')
      violations.push({
        file: relPosix,
        line: lineNumberAt(source, match.index),
        rule: 'duplicate-primitive-rule',
        detail: `Selector ${JSON.stringify(selector)} duplicates primitives[${JSON.stringify(matched.name)}]. Import ${JSON.stringify(primImport)} before local "*.module.css" and compose via cx() from "@client/components/class-names".`,
      })
    }
  }

  return violations
}

export function auditClientStyles(rootDir: string): {
  readonly tsChecked: number
  readonly cssChecked: number
  readonly violations: readonly ClientStyleViolation[]
} {
  const tsFiles: string[] = []
  for (const rootName of TS_SCAN_ROOTS) {
    const rootPath = join(rootDir, rootName)
    if (existsSync(rootPath)) {
      collectFiles(rootPath, ['.ts', '.tsx'], tsFiles)
    }
  }
  tsFiles.sort()

  const cssFiles: string[] = []
  for (const rootName of CSS_SCAN_ROOTS) {
    const rootPath = join(rootDir, rootName)
    if (existsSync(rootPath)) {
      collectFiles(rootPath, ['.css'], cssFiles)
    }
  }
  cssFiles.sort()

  const violations: ClientStyleViolation[] = []
  for (const fullPath of tsFiles) {
    const relPosix = toPosix(relative(rootDir, fullPath))
    violations.push(...auditClientStyleImports(relPosix, readFileSync(fullPath, 'utf8')))
  }
  for (const fullPath of cssFiles) {
    const relPosix = toPosix(relative(rootDir, fullPath))
    violations.push(...auditClientCssSource(relPosix, readFileSync(fullPath, 'utf8')))
  }

  return {
    tsChecked: tsFiles.length,
    cssChecked: cssFiles.length,
    violations,
  }
}

function main(): void {
  const { tsChecked, cssChecked, violations } = auditClientStyles(process.cwd())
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
    `verify:client-styles passed (${String(tsChecked)} TS/TSX + ${String(cssChecked)} CSS files checked, 0 violations)\n`,
  )
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
