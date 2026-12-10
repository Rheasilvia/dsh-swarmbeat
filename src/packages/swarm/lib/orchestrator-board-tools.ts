import type { ReadBoardResult } from '#board'
import { isNarratorName, parseMentions, type SwarmMemberRecord } from '#protocol'
import {
  asNumberArray,
  asOptionalString,
  asString,
  type OrchestratorToolContext,
} from './orchestrator-helpers.ts'

export async function executePostMessage(
  ctx: OrchestratorToolContext,
  member: SwarmMemberRecord,
  args: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>>> {
  const text = asString(args['text'])
  const channel = asOptionalString(args['channel']) ?? null
  const posted = await ctx.board.append({
    agent: member.name,
    text,
    channel,
  })
  const parsed = parseMentions(text, {
    roster: ctx.board.memberNames(),
    channels: ctx.board.listChannels().map((ch) => ch.name),
  })
  if (
    member.role === 'coordinator' &&
    /^\s*\[done\]/.test(text) &&
    parsed.names.length === 0 &&
    !parsed.all
  ) {
    ctx.board.setFinished(true)
    ctx.board.updateMember(member.name, {
      finished: true,
      status: 'waiting',
      phase: 'done',
      wake_mode: 'mentions',
      wait_since: posted.seq,
      paused: false,
    })
    ctx.stopAllMonitorTimers()
    for (const name of ctx.board.memberNames()) {
      const entry = ctx.board.member(name)
      if (
        entry === null ||
        entry.role === 'coordinator' ||
        entry.role === 'narrator' ||
        isNarratorName(entry.name) ||
        entry.killed
      ) {
        continue
      }
      const stopped = ctx.board.updateMember(entry.name, {
        status: 'stopped',
        phase: 'stopped',
        wake_mode: 'mentions',
        wait_since: posted.seq,
        paused: false,
      })
      await ctx.adapter.stopMember(stopped)
    }
    await ctx.adapter.onSwarmFinished?.()
  }
  ctx.emitStateChanged()
  return {
    ok: true,
    seq: posted.seq,
    warnings: posted.warnings,
    open_board: ctx.openBoard(),
    head: ctx.board.head,
  }
}

export function executeReadBoard(
  ctx: OrchestratorToolContext,
  member: SwarmMemberRecord,
  args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (args['status'] === true) {
    return { ok: true, status: ctx.board.status(), open_board: ctx.openBoard() }
  }
  const sinceArg = args['since']
  const limitArg = args['limit']
  const page: ReadBoardResult = ctx.board.read(member.name, {
    since: typeof sinceArg === 'number' ? sinceArg : null,
    limit: typeof limitArg === 'number' ? limitArg : 20,
    seqs: asNumberArray(args['seqs']),
    channel: asOptionalString(args['channel']) ?? null,
  })
  return { ok: true, ...page, open_board: ctx.openBoard() }
}

export function executeWait(
  ctx: OrchestratorToolContext,
  member: SwarmMemberRecord,
  args: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const sinceArg = args['since']
  const result = ctx.wake.park(member.name, {
    since: typeof sinceArg === 'number' ? sinceArg : Number.NaN,
    mentionsOnly: args['mentions_only'] !== false,
  })
  ctx.emitStateChanged()
  return {
    ok: true,
    ...result,
    open_board: ctx.openBoard(),
  }
}
