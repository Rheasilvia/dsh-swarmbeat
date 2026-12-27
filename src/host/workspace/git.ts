import { spawn } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { readErrorCode } from '@host/platform'

export interface WorkspaceGitSpawnOptions {
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly encoding?: 'utf8'
  readonly input?: Buffer
  readonly maxBuffer?: number
}

export interface WorkspaceGitSpawnResult {
  readonly status: number | null
  readonly stdout: string | Buffer | null
  readonly stderr: string | Buffer | null
  readonly error?: Error
}

export type WorkspaceGitRunner = (
  command: string,
  args: readonly string[],
  options: WorkspaceGitSpawnOptions,
) => WorkspaceGitSpawnResult | Promise<WorkspaceGitSpawnResult>

export type BranchFallbackReason = 'not-git-repo' | 'git-missing' | 'no-commit' | 'git-error'

type GitAvailability = 'unknown' | 'available' | 'git-missing'

const GIT_ENV_OVERRIDES =
  'DIR WORK_TREE INDEX_FILE COMMON_DIR OBJECT_DIRECTORY ALTERNATE_OBJECT_DIRECTORIES PREFIX CONFIG CONFIG_PARAMETERS CONFIG_COUNT CONFIG_GLOBAL CONFIG_SYSTEM CEILING_DIRECTORIES SHALLOW_FILE GRAFT_FILE REPLACE_REF_BASE ATTR_SOURCE'
    .split(' ')
    .map((key) => `GIT_${key}`)

const GIT_HARDENED_PREFIX_ARGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
] as const

const GIT_DIFF_MAX_BUFFER_BYTES = 64 * 1024 * 1024
const MAX_DETAIL_LENGTH = 160
const NO_COMMIT_PATTERN =
  /needed a single revision|invalid reference:\s*head|unknown revision|ambiguous argument ['"]?head['"]?|does not have any commits yet|unborn/i

const defaultGitRunner: WorkspaceGitRunner = (command, args, options) =>
  new Promise<WorkspaceGitSpawnResult>((resolveResult) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const buffers = {
      stdout: { chunks: [] as Buffer[], bytes: 0 },
      stderr: { chunks: [] as Buffer[], bytes: 0 },
    }
    let overflowError: Error | undefined
    let settled = false

    const finish = (result: WorkspaceGitSpawnResult): void => {
      if (settled) return
      settled = true
      resolveResult(result)
    }

    const collect = (stream: 'stdout' | 'stderr', chunk: Buffer | string): void => {
      if (settled || overflowError !== undefined) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const slot = buffers[stream]
      slot.bytes += buf.length
      if (options.maxBuffer !== undefined && slot.bytes > options.maxBuffer) {
        overflowError = Object.assign(new Error(`${stream} maxBuffer length exceeded`), {
          code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        })
        child.kill()
        return
      }
      slot.chunks.push(buf)
    }

    child.stdout.on('data', (chunk: Buffer | string) => collect('stdout', chunk))
    child.stderr.on('data', (chunk: Buffer | string) => collect('stderr', chunk))
    child.on('error', (error: Error) => finish({ status: null, stdout: null, stderr: null, error }))
    child.on('close', (status: number | null) => {
      const decode = (chunks: Buffer[]) => {
        const merged = Buffer.concat(chunks)
        return options.encoding === 'utf8' ? merged.toString('utf8') : merged
      }
      const stdout = decode(buffers.stdout.chunks)
      const stderr = decode(buffers.stderr.chunks)
      finish(
        overflowError !== undefined
          ? { status: null, stdout, stderr, error: overflowError }
          : { status, stdout, stderr },
      )
    })
    child.stdin.on('error', () => undefined)
    if (options.input !== undefined) {
      child.stdin.end(options.input)
    } else {
      child.stdin.end()
    }
  })

function readGitPath(file: string): string {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 65536) return ''
  return readFileSync(file, 'utf8').replace(/[\r\n]+$/u, '')
}

export function hasWorktreeLink(path: string): boolean {
  try {
    const directory = realpathSync.native(path)
    const link = join(directory, '.git')
    const target = /^gitdir: (.+)$/u.exec(readGitPath(link))?.[1]
    if (!target) return false
    const admin = resolve(directory, target)
    const backLink = readGitPath(join(admin, 'gitdir'))
    const common = readGitPath(join(admin, 'commondir'))
    return (
      backLink.length > 0 &&
      common.length > 0 &&
      relative(realpathSync.native(resolve(admin, backLink)), link) === '' &&
      statSync(resolve(admin, common)).isDirectory() &&
      statSync(join(admin, 'HEAD')).isFile()
    )
  } catch {
    return false
  }
}

export function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of GIT_ENV_OVERRIDES) {
    Reflect.deleteProperty(env, key)
  }
  env['GIT_TERMINAL_PROMPT'] = '0'
  env['GIT_LFS_SKIP_SMUDGE'] = '1'
  env['GIT_NO_LAZY_FETCH'] = '1'
  return env
}

export function buildHardenedGitArgs(args: readonly string[]): readonly string[] {
  return [...GIT_HARDENED_PREFIX_ARGS, ...args]
}

export function readStdText(value: string | Buffer | null | undefined): string {
  if (typeof value === 'string') return value
  if (Buffer.isBuffer(value)) return value.toString('utf8')
  return ''
}

export function readStdBuffer(value: string | Buffer | null | undefined): Buffer {
  if (Buffer.isBuffer(value)) return value
  if (typeof value === 'string') return Buffer.from(value, 'utf8')
  return Buffer.alloc(0)
}

export function isGitMissingError(result: WorkspaceGitSpawnResult): boolean {
  return readErrorCode(result.error) === 'ENOENT'
}

export function isGitFailure(result: WorkspaceGitSpawnResult): boolean {
  return isGitMissingError(result) || result.error !== undefined || result.status !== 0
}

export function formatGitStepError(
  prefix: string,
  result: WorkspaceGitSpawnResult,
  fallback = prefix,
): Error {
  const stderrText = readStdText(result.stderr)
  const rawDetail = stderrText.trim().length > 0 ? stderrText : (result.error?.message ?? '')
  return new Error(`${prefix}: ${normalizeSingleLineDetail(rawDetail, fallback)}`)
}

export function normalizeSingleLineDetail(raw: string, fallback: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (collapsed.length === 0) {
    return fallback
  }
  if (collapsed.length <= MAX_DETAIL_LENGTH) {
    return collapsed
  }
  return `${collapsed.slice(0, MAX_DETAIL_LENGTH - 3).trimEnd()}...`
}

export function classifyBranchGitFailure(
  result: WorkspaceGitSpawnResult,
  stage: 'head' | 'worktree',
): { readonly reason: Exclude<BranchFallbackReason, 'not-git-repo'>; readonly detail: string } {
  if (isGitMissingError(result)) {
    const raw = result.error?.message ?? ''
    return {
      reason: 'git-missing',
      detail: normalizeSingleLineDetail(raw, 'git executable is not available'),
    }
  }
  const stderrText = readStdText(result.stderr)
  const errorMessage = result.error?.message ?? ''
  const rawDetail = stderrText.trim().length > 0 ? stderrText : errorMessage
  if (NO_COMMIT_PATTERN.test(stderrText)) {
    return {
      reason: 'no-commit',
      detail: normalizeSingleLineDetail(rawDetail, 'root repository has no commit at HEAD'),
    }
  }
  const fallback =
    result.status !== null
      ? `git ${stage} exited with status ${String(result.status)}`
      : `git ${stage} failed`
  return {
    reason: 'git-error',
    detail: normalizeSingleLineDetail(rawDetail, fallback),
  }
}

export function formatBranchFallbackNote(reason: BranchFallbackReason, detail: string): string {
  return `branch workspace fell back to a private copy (${reason}: ${detail})`
}

export class WorkspaceGitClient {
  private readonly runner: WorkspaceGitRunner
  private availability: GitAvailability = 'unknown'

  constructor(runner?: WorkspaceGitRunner) {
    this.runner = runner ?? defaultGitRunner
  }

  isMissing(): boolean {
    return this.availability === 'git-missing'
  }

  async runText(args: readonly string[], cwd: string): Promise<WorkspaceGitSpawnResult> {
    return this.invoke(args, {
      cwd,
      env: cleanGitEnv(),
      encoding: 'utf8',
    })
  }

  async runBinary(
    args: readonly string[],
    cwd: string,
    input?: Buffer,
  ): Promise<WorkspaceGitSpawnResult> {
    return this.invoke(args, {
      cwd,
      env: cleanGitEnv(),
      maxBuffer: GIT_DIFF_MAX_BUFFER_BYTES,
      ...(input !== undefined ? { input } : {}),
    })
  }

  private async invoke(
    args: readonly string[],
    options: WorkspaceGitSpawnOptions,
  ): Promise<WorkspaceGitSpawnResult> {
    const result = await this.runner('git', buildHardenedGitArgs(args), options)
    if (isGitMissingError(result)) {
      this.availability = 'git-missing'
    } else if (result.error === undefined) {
      this.availability = 'available'
    }
    return result
  }
}
