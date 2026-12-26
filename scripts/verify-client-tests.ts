import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export interface ClientTestViolation {
  readonly file: string
  readonly line: number
  readonly rule:
    | 'no-data-testid-attr'
    | 'no-testid-query'
    | 'no-fire-event-keyboard-or-input'
    | 'no-interactive-query-selector'
  readonly detail: string
}

const SOURCE_SCAN_ROOTS = ['src/client', 'playground'] as const
const RTL_TEST_SCAN_ROOTS = ['tests/client', 'tests/playground'] as const
const E2E_TEST_SCAN_ROOTS = ['tests/integration/web', 'tests/integration/desktop'] as const
const SKIP_DIRS = new Set(['node_modules', 'lib', 'dist', 'coverage', '.git', '.venv'])

const TESTID_QUERY_RE = /^(?:get|query|find)(?:All)?ByTestId$/u
const DISALLOWED_FIRE_EVENT_METHODS = new Set(['keyDown', 'keyUp', 'keyPress', 'input', 'submit'])
const INTERACTIVE_TAG_SELECTOR_RE =
  /(?:^|[\s>+~,])(?:button|input|select|textarea|a)(?=$|[\s>+~,.#[:])/iu
const ROLE_OR_TESTID_SELECTOR_RE = /\[\s*(?:role|data-testid)\b/iu

function toPosix(pathValue: string): string {
  return pathValue.replaceAll('\\', '/')
}

function collectTsFiles(currentDir: string, out: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        collectTsFiles(fullPath, out)
      }
      continue
    }
    if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      out.push(fullPath)
    }
  }
}

function createSourceFile(relPosix: string, source: string): ts.SourceFile {
  const kind = relPosix.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  return ts.createSourceFile(relPosix, source, ts.ScriptTarget.Latest, true, kind)
}

function lineAt(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
}

function staticStringValue(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text
  }
  return null
}

function propertyNameText(name: ts.PropertyName, sf: ts.SourceFile): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  if (ts.isComputedPropertyName(name)) {
    return staticStringValue(name.expression)
  }
  return name.getText(sf)
}

export function auditDataTestIdAttributes(relPosix: string, source: string): ClientTestViolation[] {
  const sf = createSourceFile(relPosix, source)
  const violations: ClientTestViolation[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'data-testid') {
      violations.push({
        file: relPosix,
        line: lineAt(sf, node),
        rule: 'no-data-testid-attr',
        detail:
          'Do not emit data-testid attributes in client or playground code. Expose semantic ARIA roles/labels or state data-* attributes instead.',
      })
    } else if (ts.isPropertyAssignment(node) && propertyNameText(node.name, sf) === 'data-testid') {
      violations.push({
        file: relPosix,
        line: lineAt(sf, node),
        rule: 'no-data-testid-attr',
        detail:
          'Do not emit "data-testid" object properties in client or playground code. Expose semantic ARIA roles/labels instead.',
      })
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      if (node.expression.name.text === 'setAttribute' && node.arguments.length >= 1) {
        const firstArg = node.arguments[0]
        if (firstArg !== undefined && staticStringValue(firstArg) === 'data-testid') {
          violations.push({
            file: relPosix,
            line: lineAt(sf, node),
            rule: 'no-data-testid-attr',
            detail:
              'Do not set "data-testid" via setAttribute in client or playground code. Expose semantic ARIA roles/labels instead.',
          })
        }
      }
    } else if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'testid' &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'dataset'
    ) {
      violations.push({
        file: relPosix,
        line: lineAt(sf, node),
        rule: 'no-data-testid-attr',
        detail:
          'Do not access dataset.testid in client or playground code. Expose semantic ARIA roles/labels instead.',
      })
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return violations
}

export function auditClientTestSource(
  relPosix: string,
  source: string,
  options: { readonly enforceRtlDiscipline: boolean },
): ClientTestViolation[] {
  const sf = createSourceFile(relPosix, source)
  const violations: ClientTestViolation[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const callName = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null

      if (callName !== null && TESTID_QUERY_RE.test(callName)) {
        violations.push({
          file: relPosix,
          line: lineAt(sf, node),
          rule: 'no-testid-query',
          detail: `Replace ${callName}() with accessible semantic queries (getByRole, getByLabelText, getByText).`,
        })
      }

      if (options.enforceRtlDiscipline && ts.isPropertyAccessExpression(callee)) {
        if (
          ts.isIdentifier(callee.expression) &&
          callee.expression.text === 'fireEvent' &&
          DISALLOWED_FIRE_EVENT_METHODS.has(callee.name.text)
        ) {
          violations.push({
            file: relPosix,
            line: lineAt(sf, node),
            rule: 'no-fire-event-keyboard-or-input',
            detail: `Replace fireEvent.${callee.name.text}() with userEvent.keyboard()/type()/click() to exercise real focus and interaction semantics.`,
          })
        }

        if (
          (callee.name.text === 'querySelector' || callee.name.text === 'querySelectorAll') &&
          node.arguments.length >= 1
        ) {
          const firstArg = node.arguments[0]
          const selector = firstArg !== undefined ? staticStringValue(firstArg) : null
          if (
            selector !== null &&
            (INTERACTIVE_TAG_SELECTOR_RE.test(selector) ||
              ROLE_OR_TESTID_SELECTOR_RE.test(selector))
          ) {
            violations.push({
              file: relPosix,
              line: lineAt(sf, node),
              rule: 'no-interactive-query-selector',
              detail: `Avoid ${callee.name.text}(${JSON.stringify(selector)}) for interactive elements or ARIA roles; query via getByRole()/getByLabelText() instead.`,
            })
          }
        }
      }
    } else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (node.text.includes('data-testid')) {
        violations.push({
          file: relPosix,
          line: lineAt(sf, node),
          rule: 'no-testid-query',
          detail:
            'Do not query or reference "data-testid" in client, playground, or E2E tests. Use accessible roles, labels, or visible text.',
        })
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return violations
}

export function auditClientTests(rootDir: string): {
  readonly sourceChecked: number
  readonly testsChecked: number
  readonly violations: readonly ClientTestViolation[]
} {
  const sourceFiles: string[] = []
  for (const rootName of SOURCE_SCAN_ROOTS) {
    const rootPath = join(rootDir, rootName)
    if (existsSync(rootPath)) {
      collectTsFiles(rootPath, sourceFiles)
    }
  }
  sourceFiles.sort()

  const rtlTestFiles: string[] = []
  for (const rootName of RTL_TEST_SCAN_ROOTS) {
    const rootPath = join(rootDir, rootName)
    if (existsSync(rootPath)) {
      collectTsFiles(rootPath, rtlTestFiles)
    }
  }
  rtlTestFiles.sort()

  const e2eTestFiles: string[] = []
  for (const rootName of E2E_TEST_SCAN_ROOTS) {
    const rootPath = join(rootDir, rootName)
    if (existsSync(rootPath)) {
      collectTsFiles(rootPath, e2eTestFiles)
    }
  }
  e2eTestFiles.sort()

  const violations: ClientTestViolation[] = []
  for (const fullPath of sourceFiles) {
    const relPosix = toPosix(relative(rootDir, fullPath))
    violations.push(...auditDataTestIdAttributes(relPosix, readFileSync(fullPath, 'utf8')))
  }
  for (const fullPath of rtlTestFiles) {
    const relPosix = toPosix(relative(rootDir, fullPath))
    violations.push(
      ...auditClientTestSource(relPosix, readFileSync(fullPath, 'utf8'), {
        enforceRtlDiscipline: true,
      }),
    )
  }
  for (const fullPath of e2eTestFiles) {
    const relPosix = toPosix(relative(rootDir, fullPath))
    violations.push(
      ...auditClientTestSource(relPosix, readFileSync(fullPath, 'utf8'), {
        enforceRtlDiscipline: false,
      }),
    )
  }

  return {
    sourceChecked: sourceFiles.length,
    testsChecked: rtlTestFiles.length + e2eTestFiles.length,
    violations,
  }
}

function main(): void {
  const { sourceChecked, testsChecked, violations } = auditClientTests(process.cwd())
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
    `verify:client-tests passed (${String(sourceChecked)} source + ${String(testsChecked)} test files checked, 0 violations)\n`,
  )
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
