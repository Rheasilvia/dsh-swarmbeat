import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import ts from 'typescript'
import { assertSdkSources, loadSdkTarget, SDK_LINES } from './dsh-sdk.ts'

function check(target: ReturnType<typeof loadSdkTarget>, declarations: boolean): void {
  const config: unknown = JSON.parse(readFileSync('tsconfig.json', 'utf8'))
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, process.cwd())
  const { options, fileNames } = parsed
  const roots = declarations
    ? ['index', 'commands', 'tools', 'client/index'].map((name) =>
        resolve('lib/types', name + '.d.ts'),
      )
    : [...fileNames, target.contract]
  for (const file of roots) {
    if (!existsSync(file)) throw new Error(`Missing TypeScript input ${file}`)
  }
  const program = ts.createProgram(roots, {
    ...options,
    paths: declarations ? target.paths : { ...options.paths, ...target.paths },
    skipLibCheck: !declarations,
  })
  const files = program.getSourceFiles()
  assertSdkSources(
    target,
    files.map((file) => file.fileName),
  )
  const diagnostics = [
    ...parsed.errors,
    ...(declarations
      ? roots.flatMap((name) => {
          const source = program.getSourceFile(name)
          if (!source) throw new Error(`Missing declaration ${name}`)
          return [
            ...program.getSyntacticDiagnostics(source),
            ...program.getSemanticDiagnostics(source),
          ]
        })
      : ts.getPreEmitDiagnostics(program)),
  ]
  if (diagnostics.length > 0) {
    throw new Error(
      ts.formatDiagnostics(diagnostics, {
        getCurrentDirectory: () => ts.sys.getCurrentDirectory(),
        getCanonicalFileName: (name) => name,
        getNewLine: () => ts.sys.newLine,
      }),
    )
  }
  process.stdout.write(
    `DSH ${target.version} checked ${roots.length} ${declarations ? 'public declarations' : 'source files'}\n`,
  )
}

function main(): void {
  const { values } = parseArgs({
    options: {
      'dsh03-sdk': { type: 'string' },
      'dsh04-sdk': { type: 'string' },
      only: { type: 'string' },
      declarations: { type: 'boolean' },
    },
  })
  const lines = SDK_LINES.filter((line) => values.only === undefined || values.only === line)
  if (lines.length === 0) throw new Error('Expected --only 03 or --only 04')
  const targets = lines.map((line) =>
    loadSdkTarget(line, values[`dsh${line}-sdk`] ?? process.env[`DSH_${line}_SDK_ROOT`]),
  )
  for (const target of targets) check(target, values.declarations === true)
}

try {
  main()
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
