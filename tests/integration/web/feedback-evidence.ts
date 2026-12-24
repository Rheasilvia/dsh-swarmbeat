import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { z } from 'zod'

const eventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('step/start'),
    data: z.object({ turn: z.number(), step: z.number() }),
  }),
  z.object({
    type: z.literal('turn/end'),
    seq: z.number(),
    data: z.object({ turn: z.number(), reason: z.object({ kind: z.string() }) }),
  }),
  z.object({
    type: z.literal('user/message'),
    seq: z.number(),
    data: z.object({
      source: z.object({
        kind: z.literal('agy-swarm/board-wake'),
        reason: z.string(),
        seqs: z.array(z.number()),
      }),
    }),
  }),
])

export function feedbackEvidence(
  workspace: string,
  seqs: {
    readonly start: number
    readonly f41: number
    readonly f42: number
    readonly f43: number
  },
) {
  const cwd = join(dirname(workspace), '.dsh')
  const manifests = globSync('agy-swarm/*/runtime.json', { cwd })
  assert.equal(manifests.length, 1)
  const runtime = z
    .object({
      members: z.object({ defaults: z.object({ dsh_session_id: z.string().regex(/^[\w-]+$/u) }) }),
    })
    .parse(JSON.parse(readFileSync(join(cwd, manifests[0]!), 'utf8')))
  const files = globSync(
    'sessions/*/' + runtime.members.defaults.dsh_session_id + '/session.v4.jsonl.zstd',
    { cwd },
  )
  assert.equal(files.length, 1)
  const lines = zstdDecompressSync(readFileSync(join(cwd, files[0]!)))
    .toString()
    .trim()
    .split('\n')
  let position: { turn: number; step: number } | undefined
  const notices: {
    turn: number
    step: number
    sessionSeq: number
    boardSeqs: number[]
    reason: string
  }[] = []
  const ends = new Map<number, { sessionSeq: number; reason: string }>()
  for (const line of lines) {
    const parsed = eventSchema.safeParse(JSON.parse(line))
    if (!parsed.success) continue
    const e = parsed.data
    if (e.type === 'step/start') position = e.data
    else if (e.type === 'turn/end')
      ends.set(e.data.turn, { sessionSeq: e.seq, reason: e.data.reason.kind })
    else if (position && e.data.source.seqs.some((seq) => seq >= seqs.start))
      notices.push({
        ...position,
        sessionSeq: e.seq,
        boardSeqs: e.data.source.seqs,
        reason: e.data.source.reason,
      })
  }
  const [start, update, resume] = notices
  assert(start && update && resume && notices.length === 3, JSON.stringify(notices))
  assert(start.boardSeqs.includes(seqs.start))
  assert.equal(update.reason, 'working_mentions')
  assert.deepEqual(update.boardSeqs, [seqs.f41, seqs.f42])
  assert.equal(update.turn, start.turn)
  assert.equal(update.step, start.step + 1)
  const stopped = ends.get(update.turn)
  assert(stopped && stopped.reason === 'aborted' && stopped.sessionSeq > update.sessionSeq)
  assert(resume.sessionSeq > stopped.sessionSeq && resume.turn > update.turn)
  assert.equal(resume.reason, 'manual_resume')
  assert.deepEqual(resume.boardSeqs, [seqs.f43])
  return { notices, stopped }
}
