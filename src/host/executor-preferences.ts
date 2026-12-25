import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { SwarmExecutorModelConfig } from '@shared'
import { validateDshExecutorChoice } from '@host/adapter'
import { lookupOptionalService } from './dsh-compat.ts'
import { runSqliteTx, type HostIo } from './io-service.ts'
import { jsonResponse } from './stage-content.ts'

export interface SessionExecutorPreference extends SwarmExecutorModelConfig {
  readonly rev: number
  readonly createdAt: number
}

export interface ExecutorPreferenceManager {
  readonly lookup: (agent: Agent) => SessionExecutorPreference
  readonly handleRequest: (request: Request) => Promise<Response>
  readonly dispose: () => void
}

interface Statements {
  readonly row: StatementSync
  readonly recent: StatementSync
  readonly init: StatementSync
  readonly save: StatementSync
  readonly remember: StatementSync
}

const EMPTY: SwarmExecutorModelConfig = { provider: '', model: '', effort: '' }
const isText = (v: unknown): v is string => typeof v === 'string' && (v === '' || v.trim() !== '')
const isVer = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const keyOf = (a: Agent) => JSON.stringify([a.id, a.session.header.createdAt])
const reject = (status: number, headers?: Readonly<Record<string, string>>) =>
  jsonResponse({ error: 'Executor' }, 'GET', status, headers)

function parseChoice(raw: string): SwarmExecutorModelConfig {
  if (raw === '') return { ...EMPTY }
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
  const { provider, model, effort } = parsed as Record<string, unknown>
  if (
    !isText(provider) ||
    !isText(model) ||
    !isText(effort) ||
    Boolean(provider) !== Boolean(model)
  ) {
    throw new Error()
  }
  return { provider, model, effort }
}

function ensureSchema(db: DatabaseSync): void {
  const readVer = () =>
    (
      db.prepare("SELECT version FROM swarmbeat_schema WHERE component='executor'").get() as
        { readonly version?: unknown } | undefined
    )?.version
  const has = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='swarmbeat_schema'")
    .get()
  const present = has ? readVer() : undefined
  if (present !== undefined) {
    if (present !== 1) throw new Error()
    return
  }
  runSqliteTx(db, () => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS swarmbeat_schema(component TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT',
    )
    const ver = readVer()
    if (ver === undefined) {
      db.exec(
        "CREATE TABLE executor_root_preferences(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,value TEXT NOT NULL) STRICT;CREATE TABLE executor_home_defaults(scope TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;INSERT INTO swarmbeat_schema VALUES('executor',1)",
      )
    } else if (ver !== 1) {
      throw new Error()
    }
  })
}

export function createExecutorPreferenceManager(
  ctx: Context,
  io: HostIo,
  isRoot: (agent: Agent) => boolean,
): ExecutorPreferenceManager {
  if (!io.hasProfile()) {
    return {
      lookup: (a) => ({ rev: 0, createdAt: a.session.header.createdAt, ...EMPTY }),
      handleRequest: async (req) =>
        req.method !== 'GET' && req.method !== 'POST'
          ? reject(405, { Allow: 'GET, POST' })
          : reject(503),
      dispose: () => undefined,
    }
  }

  const cache = new WeakMap<DatabaseSync, Statements>()
  const pending = new WeakMap<Session, string | null>()
  const needsFlush = new WeakSet<Session>()
  const completing = new WeakMap<Session, Promise<void>>()

  const stmts = (db: DatabaseSync): Statements => {
    let s = cache.get(db)
    if (s === undefined) {
      s = {
        row: db.prepare('SELECT rev,value FROM executor_root_preferences WHERE id=?'),
        recent: db.prepare("SELECT value FROM executor_home_defaults WHERE scope='default'"),
        init: db.prepare(
          'INSERT INTO executor_root_preferences VALUES(?,0,?) ON CONFLICT(id) DO NOTHING',
        ),
        save: db.prepare(
          'UPDATE executor_root_preferences SET value=?,rev=rev+1 WHERE id=? AND rev=?',
        ),
        remember: db.prepare(
          "INSERT INTO executor_home_defaults VALUES('default',?) ON CONFLICT(scope) DO UPDATE SET value=excluded.value",
        ),
      }
      cache.set(db, s)
    }
    return s
  }

  const complete = (agent: Agent): Promise<void> => {
    const session = agent.session
    const existing = completing.get(session)
    if (existing !== undefined) return existing
    const task = (async () => {
      const initial = pending.get(session)
      if (initial === null) throw new Error()
      try {
        if (initial) {
          const key = keyOf(agent)
          await io.runSqliteWrite((db) => stmts(db).init.run(key, initial), {
            initSchema: ensureSchema,
          })
        }
        await io.confirmSessionDurable(agent)
        pending.delete(session)
        needsFlush.delete(session)
      } catch (error) {
        needsFlush.add(session)
        throw error
      }
    })().finally(() => {
      if (completing.get(session) === task) completing.delete(session)
    })
    completing.set(session, task)
    return task
  }

  const offSession = ctx.on('session/created', (s: Session) => {
    const h = s.header as { readonly origin?: unknown; readonly parentSession?: unknown }
    if (h.origin !== undefined || h.parentSession !== undefined) return
    try {
      const last = io.readSqliteSync((db) => {
        const r = stmts(db).recent.get() as { readonly value?: unknown } | undefined
        return typeof r?.value === 'string' ? r.value : ''
      }, ensureSchema)
      pending.set(s, last)
    } catch {
      pending.set(s, null)
    }
  })

  const offAgent = ctx.on('agent/created', async ({ agent, source }) => {
    try {
      if (!isRoot(agent) || !pending.has(agent.session)) return
      if (source === 'startup') await complete(agent)
      else pending.delete(agent.session)
    } catch {
      return
    }
  })

  const readPref = (db: DatabaseSync, agent: Agent): SessionExecutorPreference => {
    const r = stmts(db).row.get(keyOf(agent)) as
      { readonly rev?: unknown; readonly value?: unknown } | undefined
    if (r && (!isVer(r.rev) || typeof r.value !== 'string')) throw new Error()
    return {
      rev: (r?.rev as number | undefined) ?? 0,
      createdAt: agent.session.header.createdAt,
      ...parseChoice((r?.value as string | undefined) ?? ''),
    }
  }

  const lookup = (agent: Agent): SessionExecutorPreference => {
    if (pending.has(agent.session)) throw new Error()
    return io.readSqliteSync((db) => readPref(db, agent), ensureSchema)
  }

  const handleRequest = async (request: Request): Promise<Response> => {
    try {
      const writing = request.method === 'POST'
      if (!writing && request.method !== 'GET') return reject(405, { Allow: 'GET, POST' })
      if (
        writing &&
        request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
          'application/json'
      ) {
        return reject(415)
      }
      const parsed: unknown = writing ? await request.json().catch(() => null) : null
      if (writing && (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))) {
        return reject(400)
      }
      const body = parsed as Readonly<Record<string, unknown>> | null
      const id = writing ? body?.['sessionId'] : new URL(request.url).searchParams.get('sessionId')
      if (typeof id !== 'string' || !id) return reject(400)
      if (writing && (!isVer(body?.['rev']) || !isVer(body?.['createdAt']))) return reject(400)
      const agents = lookupOptionalService(ctx, 'agents')
      const sid = id as SessionId
      const agent = agents?.get(sid)
      if (!agent || !isRoot(agent)) return reject(404)
      if (needsFlush.has(agent.session)) {
        await complete(agent)
        if (agents?.get(sid) !== agent) return reject(409)
      }
      if (pending.has(agent.session)) throw new Error()
      const prior = await io.readSqlite((db) => readPref(db, agent), {
        initSchema: ensureSchema,
        signal: request.signal,
      })
      if (!writing) return jsonResponse(prior, 'GET')

      const rev = body!['rev'] as number
      const createdAt = body!['createdAt'] as number
      if (prior.createdAt !== createdAt || prior.rev !== rev) return reject(409)
      const provider = body!['provider']
      const model = body!['model']
      const effort = body!['effort']
      if (
        !isText(provider) ||
        !isText(model) ||
        !isText(effort) ||
        Boolean(provider) !== Boolean(model)
      ) {
        return reject(422)
      }
      if (provider || effort) {
        const failed = await validateDshExecutorChoice(ctx, agent.model.current(), {
          provider,
          model,
          effort,
        })
        if (failed !== null) return reject(failed)
      }
      await io.confirmSessionDurable(agent, request.signal)
      if (agents?.get(sid) !== agent || !isRoot(agent) || request.signal.aborted) return reject(409)
      const key = keyOf(agent)
      const value = provider || effort ? JSON.stringify({ provider, model, effort }) : ''
      const saved = await io.runSqliteWrite(
        (db) => {
          if (request.signal.aborted || agents?.get(sid) !== agent) return false
          const s = stmts(db)
          if (!s.row.get(key)) s.init.run(key, '')
          if (!Number(s.save.run(value, key, rev).changes)) return false
          s.remember.run(value)
          return true
        },
        { initSchema: ensureSchema, signal: request.signal },
      )
      return saved
        ? jsonResponse({ provider, model, effort, createdAt, rev: rev + 1 }, 'GET')
        : reject(409)
    } catch {
      return reject(request.signal.aborted ? 409 : 503)
    }
  }

  return {
    lookup,
    handleRequest,
    dispose: () => {
      offSession()
      offAgent()
    },
  }
}
