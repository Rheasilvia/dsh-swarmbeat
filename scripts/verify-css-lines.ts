import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

interface CssLineViolation {
  readonly file: string
  readonly lines: number
}

const MAX_CSS_LINES = 300
const SCAN_ROOTS = ['src/client', 'playground'] as const
const SKIP_DIRS = new Set(['node_modules', 'lib', 'dist', 'coverage', '.git', '.venv'])

function toPosix(relPath: string): string {
  return relPath.replaceAll('\\', '/')
}

function collectCssFiles(currentDir: string, out: string[]): void {
  const entries = readdirSync(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        collectCssFiles(fullPath, out)
      }
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.css')) {
      out.push(fullPath)
    }
  }
}

function countNewlines(content: string): number {
  let count = 0
  for (let index = 0; index < content.length; index++) {
    if (content.charCodeAt(index) === 10) {
      count++
    }
  }
  return count
}

function main(): void {
  const rootDir = process.cwd()
  const files: string[] = []
  for (const rootName of SCAN_ROOTS) {
    const rootPath = join(rootDir, rootName)
    if (existsSync(rootPath)) {
      collectCssFiles(rootPath, files)
    }
  }
  files.sort()

  const violations: CssLineViolation[] = []
  let maxLines = 0
  for (const fullPath of files) {
    const lines = countNewlines(readFileSync(fullPath, 'utf8'))
    if (lines > maxLines) {
      maxLines = lines
    }
    if (lines > MAX_CSS_LINES) {
      violations.push({
        file: toPosix(relative(rootDir, fullPath)),
        lines,
      })
    }
  }

  if (violations.length > 0) {
    for (const violation of violations) {
      process.stderr.write(
        `${violation.file}: ${String(violation.lines)} lines exceeds max ${String(MAX_CSS_LINES)}\n`,
      )
    }
    process.exitCode = 1
    return
  }

  process.stdout.write(
    `verify:css-lines passed (${String(files.length)} files checked, max ${String(maxLines)}/${String(MAX_CSS_LINES)} lines)\n`,
  )
}

main()
