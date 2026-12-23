import { spawn } from 'node:child_process'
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

const GIT_ENV_OVERRIDES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CEILING_DIRECTORIES',
  'GIT_SHALLOW_FILE',
  'GIT_GRAFT_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_ATTR_SOURCE',
] as const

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
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let overflowError: Error | undefined
    let settled = false

    const finish = (result: WorkspaceGitSpawnResult): void => {
      if (settled) return
      settled = true
      resolveResult(result)
    }

    const collect = (
      stream: 'stdout' | 'stderr',
      chunks: Buffer[],
      chunk: Buffer | string,
    ): void => {
      if (settled || overflowError !== undefined) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (stream === 'stdout') {
        stdoutBytes += buf.length
      } else {
        stderrBytes += buf.length
      }
      const totalBytes = stream === 'stdout' ? stdoutBytes : stderrBytes
      if (options.maxBuffer !== undefined && totalBytes > options.maxBuffer) {
        overflowError = Object.assign(new Error(`${stream} maxBuffer length exceeded`), {
          code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        })
        child.kill()
        return
      }
      chunks.push(buf)
    }

    child.stdout.on('data', (chunk: Buffer | string) => {
      collect('stdout', stdoutChunks, chunk)
    })
    child.stderr.on('data', (chunk: Buffer | string) => {
      collect('stderr', stderrChunks, chunk)
    })
    child.on('error', (error: Error) => {
      finish({ status: null, stdout: null, stderr: null, error })
    })
    child.on('close', (status: number | null) => {
      const stdoutBuffer = Buffer.concat(stdoutChunks)
      const stderrBuffer = Buffer.concat(stderrChunks)
      const stdout = options.encoding === 'utf8' ? stdoutBuffer.toString('utf8') : stdoutBuffer
      const stderr = options.encoding === 'utf8' ? stderrBuffer.toString('utf8') : stderrBuffer
      if (overflowError !== undefined) {
        finish({ status: null, stdout, stderr, error: overflowError })
        return
      }
      finish({ status, stdout, stderr })
    })
    child.stdin.on('error', () => undefined)
    if (options.input !== undefined) {
      child.stdin.end(options.input)
    } else {
      child.stdin.end()
    }
  })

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
  fallback: string,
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
