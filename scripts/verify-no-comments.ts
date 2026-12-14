import { readdirSync, readFileSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import ts from 'typescript'

interface CommentViolation {
  readonly file: string
  readonly line: number
  readonly column: number
  readonly kind: string
}

const SKIP_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.git',
  '.scratch',
  '.husky',
  '.dsh-dev',
  '.venv',
])

const SCRIPT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs'])
const MARKUP_EXTENSIONS = new Set(['.html', '.svg'])

function collectFiles(rootDir: string, directory: string, out: string[]): void {
  const entries = readdirSync(directory, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      const rel = relative(rootDir, fullPath)
      if (!SKIP_DIRECTORIES.has(entry.name) && rel !== 'lib') {
        collectFiles(rootDir, fullPath, out)
      }
      continue
    }
    if (!entry.isFile()) continue
    const ext = extname(entry.name).toLowerCase()
    if (SCRIPT_EXTENSIONS.has(ext) || ext === '.css' || MARKUP_EXTENSIONS.has(ext)) {
      out.push(fullPath)
    }
  }
}

function lineAndColumnAt(
  content: string,
  offset: number,
): { readonly line: number; readonly column: number } {
  let line = 1
  let lineStart = 0
  for (let index = 0; index < offset; index++) {
    if (content.charCodeAt(index) === 10) {
      line++
      lineStart = index + 1
    }
  }
  return { line, column: offset - lineStart + 1 }
}

function scanScriptFile(relPath: string, content: string): CommentViolation[] {
  const sourceFile = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true)
  const rangesByStart = new Map<number, ts.CommentRange>()

  const record = (ranges: readonly ts.CommentRange[] | undefined): void => {
    if (ranges === undefined) return
    for (const range of ranges) {
      if (!rangesByStart.has(range.pos)) {
        rangesByStart.set(range.pos, range)
      }
    }
  }

  const visit = (node: ts.Node): void => {
    record(ts.getLeadingCommentRanges(content, node.getFullStart()))
    record(ts.getTrailingCommentRanges(content, node.getEnd()))
    for (const child of node.getChildren(sourceFile)) {
      visit(child)
    }
  }

  visit(sourceFile)

  return [...rangesByStart.values()]
    .sort((left, right) => left.pos - right.pos)
    .map((range) => {
      const pos = lineAndColumnAt(content, range.pos)
      return {
        file: relPath,
        line: pos.line,
        column: pos.column,
        kind: ts.SyntaxKind[range.kind],
      }
    })
}

function scanCssFile(relPath: string, content: string): CommentViolation[] {
  const violations: CommentViolation[] = []
  let inString: string | null = null
  for (let index = 0; index < content.length - 1; index++) {
    const ch = content[index]
    const next = content[index + 1]
    if (inString !== null) {
      if (ch === '\\') {
        index++
        continue
      }
      if (ch === inString) {
        inString = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = ch
      continue
    }
    if (ch === '/' && next === '*') {
      const pos = lineAndColumnAt(content, index)
      violations.push({
        file: relPath,
        line: pos.line,
        column: pos.column,
        kind: 'CssComment',
      })
      index++
    }
  }
  return violations
}

function scanMarkupFile(relPath: string, content: string): CommentViolation[] {
  const violations: CommentViolation[] = []
  let searchFrom = 0
  while (true) {
    const found = content.indexOf('<!--', searchFrom)
    if (found < 0) break
    const pos = lineAndColumnAt(content, found)
    violations.push({
      file: relPath,
      line: pos.line,
      column: pos.column,
      kind: 'HtmlComment',
    })
    searchFrom = found + 4
  }
  return violations
}

function main(): void {
  const rootDir = process.cwd()
  const files: string[] = []
  collectFiles(rootDir, rootDir, files)
  files.sort()

  const violations: CommentViolation[] = []
  for (const filePath of files) {
    const relPath = relative(rootDir, filePath)
    const content = readFileSync(filePath, 'utf8')
    const ext = extname(filePath).toLowerCase()
    if (SCRIPT_EXTENSIONS.has(ext)) {
      violations.push(...scanScriptFile(relPath, content))
    } else if (ext === '.css') {
      violations.push(...scanCssFile(relPath, content))
    } else if (MARKUP_EXTENSIONS.has(ext)) {
      violations.push(...scanMarkupFile(relPath, content))
    }
  }

  if (violations.length > 0) {
    for (const violation of violations) {
      process.stderr.write(
        `${violation.file}:${violation.line}:${violation.column} [${violation.kind}] comments are forbidden\n`,
      )
    }
    process.exitCode = 1
    return
  }

  process.stdout.write(
    `verify:no-comments passed (${String(files.length)} files scanned, 0 comments)\n`,
  )
}

main()
