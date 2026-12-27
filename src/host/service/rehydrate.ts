import type { Context } from '@deepseek-ai/cordis'
import type { StorageMigration } from '@host/persistence'
import { errorMessage } from '@host/platform'

export function warnServiceRehydrate(ctx: Context, sessionId: string, error: unknown): void {
  const message = `swarm auto-rehydrate failed for ${sessionId}: ${errorMessage(error)}`
  if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message)
  else process.stderr.write(`${message}\n`)
}

export function shouldAutoRehydrateBoard(
  ctx: Context,
  migration: StorageMigration | null,
  sessionId: string,
  dir: string,
): boolean {
  const report = migration?.inspectBoardStatus(dir)
  if (report === undefined) return false
  const canRecover =
    report.status === 'corrupt' &&
    report.diagnostic?.code === 'migration_incomplete' &&
    migration!.canAutoRecoverInterruptedBoard(dir)
  if (report.status === 'corrupt' && !canRecover) {
    warnServiceRehydrate(
      ctx,
      sessionId,
      new Error(`${report.diagnostic?.code ?? 'corrupt'} board metadata; mount skipped`),
    )
    return false
  }
  return report.status === 'unfinished' || canRecover
}
