import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SwarmOrchestrator } from '@host/swarm'
import { WorkspaceManager } from '@host/workspace'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

function setup(defaultWorkspaceMode: 'inherit' | 'share' = 'inherit') {
  const root = mkdtempSync(join(tmpdir(), 'swarm-allocation-'))
  const dir = join(root, 'board')
  const adapter = new ScriptedSwarmAdapter({
    swarmDir: dir,
    workspaceRoot: root,
    models: ['mock-fast'],
  })
  const swarm = new SwarmOrchestrator({
    adapter,
    dir,
    swarmId: 'allocation',
    workspaceRoot: root,
    defaultWorkspaceMode,
  })
  onTestFinished(() => {
    swarm.close()
    rmSync(root, { recursive: true, force: true })
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  swarm.onTurnStart('coordinator')
  const add = (name: string, extra: Readonly<Record<string, unknown>> = {}) =>
    swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name,
      brief: 'Inspect input',
      ...extra,
    })
  const addCopy = (name: string) => add(name, { workspace: 'share', paths: ['input'] })
  const privateDir = join(dir, 'workspaces')
  writeFileSync(join(root, 'input'), 'project')
  const addSource = async () => {
    expect(await addCopy('source')).toMatchObject({ ok: true })
    swarm.onTurnStart('source')
    adapter.recordCompletedTurn('source', [{ role: 'assistant', content: 'ready' }])
    const primary = swarm.board.member('source')!.workspace!
    const extra = await swarm.workspaces.create({
      memberName: 'extra',
      kind: 'share',
      paths: ['input'],
    })
    swarm.board.updateMemberMetadata('source', { workspaces: [primary, extra] })
    writeFileSync(join(primary.path, 'input'), 'first root')
    writeFileSync(join(extra.path, 'input'), 'second root')
    return [primary, extra] as const
  }
  return { root, dir, privateDir, swarm, adapter, add, addCopy, addSource }
}

it.each(['independent first', 'fork first'])(
  'keeps heir and heir-2 in exclusive roots, %s',
  async (order) => {
    const { swarm, add, addSource, addCopy, privateDir } = setup()
    const [primary, extra] = await addSource()
    const fork = async () => {
      expect(await add('heir', { fork: 'source' })).toMatchObject({ ok: true })
      const roots = swarm.board.member('heir')!.workspaces!
      expect(roots).toHaveLength(2)
      writeFileSync(join(roots[1]!.path, 'work'), 'fork work')
    }
    const independent = async () => {
      expect(await addCopy('heir-2')).toMatchObject({ ok: true })
      writeFileSync(join(swarm.board.member('heir-2')!.workspace!.path, 'work'), 'independent work')
    }
    if (order === 'independent first') {
      await independent()
      await fork()
    } else {
      await fork()
      await independent()
    }
    const [first, second] = swarm.board.member('heir')!.workspaces!
    const other = swarm.board.member('heir-2')!.workspace!
    expect(readFileSync(join(other.path, 'work'), 'utf8')).toBe('independent work')
    expect(readFileSync(join(second!.path, 'work'), 'utf8')).toBe('fork work')
    expect(readFileSync(join(first!.path, 'input'), 'utf8')).toBe('first root')
    expect(readFileSync(join(second!.path, 'input'), 'utf8')).toBe('second root')
    const roots = [primary, extra, first!, second!, other]
    expect(new Set(roots.map((entry) => entry.id)).size).toBe(5)
    for (const entry of roots) {
      expect(entry.id).toMatch(
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
      )
      expect(entry.path).toBe(join(privateDir, entry.id!))
      expect(entry.baseline_id).toBeTruthy()
    }
    expect(first!.source_id).toBe(primary.id)
    expect(second!.source_id).toBe(extra.id)
  },
)

it('keeps unknown directories and concurrent homonyms isolated', async () => {
  const { privateDir, swarm } = setup()
  const legacy = join(privateDir, 'example')
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(legacy, 'only-copy'), 'keep')
  const descriptors = await Promise.all(
    ['example', 'example', 'Example'].map((memberName) =>
      swarm.workspaces.create({ memberName, kind: 'share', paths: ['input'] }),
    ),
  )
  expect(readFileSync(join(legacy, 'only-copy'), 'utf8')).toBe('keep')
  expect(new Set(descriptors.map((entry) => basename(entry.path))).size).toBe(3)
})

it('rolls back only the private roots created by a failed multi-root allocation', async () => {
  const { privateDir, swarm, addSource, addCopy, add } = setup()
  const [, extra] = await addSource()
  expect(await addCopy('heir')).toMatchObject({ ok: true })
  const primary = swarm.board.member('heir')!.workspace!
  const unknown = join(privateDir, 'retry')
  mkdirSync(unknown, { recursive: true })
  writeFileSync(join(unknown, 'old'), 'untouched')
  rmSync(extra.path, { recursive: true })
  const before = readdirSync(privateDir)
  const head = swarm.board.head
  const retry = await add('retry', { fork: 'source' })
  expect(retry.ok).toBe(false)
  expect('reason' in retry && retry.reason).toMatch(/failed to fork every workspace.*source/)
  expect(swarm.board.head).toBe(head)
  expect(swarm.board.member('retry')).toBeNull()
  expect(readdirSync(privateDir)).toEqual(before)
  expect(readFileSync(join(unknown, 'old'), 'utf8')).toBe('untouched')
  expect(readFileSync(join(primary.path, 'input'), 'utf8')).toBe('project')
})

it('retains a replacement directory after failure even at a freshly reserved path', async () => {
  const { root, dir } = setup()
  let replaced = ''
  const manager = new WorkspaceManager({
    root,
    baseDir: dir,
    hooks: {
      copyTree(_from, to) {
        mkdirSync(to, { recursive: true })
        renameSync(to, to + '-old')
        mkdirSync(to)
        replaced = join(to, 'new-owner')
        writeFileSync(replaced, 'keep')
        throw new Error('copy interrupted')
      },
    },
  })
  await expect(
    manager.create({ memberName: 'bad', kind: 'share', paths: ['input'] }),
  ).rejects.toThrow(/copy interrupted/)
  expect(existsSync(replaced)).toBe(true)
})

it('refuses a redirected private container without writing through it', async () => {
  const { root, privateDir, swarm } = setup()
  const foreign = join(root, 'foreign')
  mkdirSync(foreign)
  symlinkSync(foreign, privateDir, 'dir')
  await expect(
    swarm.workspaces.create({ memberName: 'copy', kind: 'share', paths: ['input'] }),
  ).rejects.toThrow()
  expect(readdirSync(foreign)).toEqual([])
})

it.each(['inherit', 'share'] as const)(
  'requires an explicit input scope for every new share (default %s)',
  async (mode) => {
    const { root, swarm, add } = setup(mode)
    const request = mode === 'inherit' ? { workspace: 'share' } : {}
    for (const paths of [
      undefined,
      [],
      ['  '],
      [root],
      ['..'],
      ['not-here'],
      ['input', 'not-here'],
      ['input/../input'],
      ['C:\\abs'],
    ]) {
      expect(await add('unsafe', { ...request, paths })).toMatchObject({ ok: false })
      expect(swarm.board.member('unsafe')).toBeNull()
    }
    for (const workspace of ['inherit', 'branch']) {
      const failure = await add('unsafe', { workspace, paths: ['input'] })
      expect(failure.ok).toBe(false)
      expect('reason' in failure && failure.reason).toMatch(/paths/i)
    }
    expect(swarm.board.head).toBe(0)
    expect(await add('scoped', { ...request, paths: ['input'] })).toMatchObject({ ok: true })
    expect(swarm.board.member('scoped')!.workspace!.kind).toBe('share')
  },
)

it('walks only selected inputs, rejects links and excluded explicit inputs, and reports recursive exclusions', async () => {
  const { root, swarm, add } = setup()
  const nested = join(root, 'selected', 'tree')
  mkdirSync(nested, { recursive: true })
  writeFileSync(join(nested, 'permitted'), 'yes')
  writeFileSync(join(root, 'selected', 'unselected'), 'no')
  for (const name of ['.git', 'node_modules', '.swarm-data', '.dsh', '.venv']) {
    mkdirSync(join(nested, name))
    symlinkSync(join(root, 'input'), join(nested, name, 'hidden'))
  }
  for (const name of ['.env', '.env.local', '.npmrc', 'private.pem']) {
    writeFileSync(join(nested, name), 'secret')
  }
  symlinkSync(nested, join(root, 'unrelated'), 'dir')
  const assign = (paths: string[]) => add('copy', { workspace: 'share', paths })
  for (const paths of [
    ['unrelated'],
    ['unrelated/permitted'],
    ['.'],
    ['selected/tree/.env'],
    ['selected/tree', '.'],
    ['selected/tree', 'selected/tree/.env'],
    ['selected/tree/node_modules/hidden'],
    ['board'],
  ]) {
    expect(await assign(paths)).toMatchObject({ ok: false })
    expect(swarm.board.member('copy')).toBeNull()
  }
  expect(await assign(['selected/tree', './selected/tree/permitted'])).toMatchObject({ ok: true })
  const copy = swarm.board.member('copy')!.workspace!
  expect(readdirSync(copy.path)).toEqual(['selected'])
  expect(readdirSync(join(copy.path, 'selected'))).toEqual(['tree'])
  expect(readdirSync(join(copy.path, 'selected', 'tree'))).toEqual(['permitted'])
  expect(readFileSync(join(copy.path, 'selected', 'tree', 'permitted'), 'utf8')).toBe('yes')
  expect(copy.note).toContain('selected/tree/.env.local')
  expect(copy.note).toContain('selected/tree/node_modules')
  expect(copy.note).not.toContain('secret')
})

it('opts into an eligible whole tree explicitly and preserves all new private inputs on fork', async () => {
  const { root, swarm, add, addSource } = setup()
  writeFileSync(join(root, 'not-in-scope'), 'extra')
  const [first] = await addSource()
  mkdirSync(join(first.path, 'node_modules'))
  writeFileSync(join(first.path, 'node_modules', 'generated'), 'keep')
  writeFileSync(join(first.path, '.env'), 'created in private root')
  expect(await add('implicit', { fork: 'source', paths: ['input'] })).toMatchObject({ ok: false })
  expect(await add('forked', { fork: 'source' })).toMatchObject({ ok: true })
  const fork = swarm.board.member('forked')!.workspace!
  expect(readFileSync(join(fork.path, 'node_modules', 'generated'), 'utf8')).toBe('keep')
  expect(readFileSync(join(fork.path, '.env'), 'utf8')).toBe('created in private root')
  expect(existsSync(join(fork.path, 'not-in-scope'))).toBe(false)
  expect(await add('fresh', { fork: 'source', workspace: 'share', paths: ['.'] })).toMatchObject({
    ok: true,
  })
  const fresh = swarm.board.member('fresh')!.workspace!
  expect(readFileSync(join(fresh.path, 'not-in-scope'), 'utf8')).toBe('extra')
  expect(readFileSync(join(fresh.path, 'input'), 'utf8')).toBe('project')
  expect(existsSync(join(fresh.path, 'board'))).toBe(false)
  expect(fresh.note).toContain('board')
})

it('refuses non-Git branch without publishing a copy or dropping isolation', async () => {
  const { add, swarm } = setup()
  const result = await add('brancher', { workspace: 'branch' })
  expect(result.ok).toBe(false)
  expect('reason' in result && result.reason).toMatch(/not a git repository/i)
  expect(swarm.board.member('brancher')).toBeNull()
  expect(swarm.board.head).toBe(0)
})

it('fails a moving fork source and protects it against simultaneous removal', async () => {
  const { root, dir, swarm, privateDir } = setup()
  const source = await swarm.workspaces.create({
    memberName: 'source',
    kind: 'share',
    paths: ['input'],
  })
  const manager = new WorkspaceManager({
    root,
    baseDir: dir,
    hooks: {
      async copyTree(from, to) {
        expect(manager.hasReaders(source)).toBe(true)
        await expect(manager.remove(source)).rejects.toThrow(/in use/)
        writeFileSync(join(to, 'input'), readFileSync(join(from, 'input')))
        writeFileSync(join(from, 'input'), 'late write')
      },
    },
  })
  await expect(manager.fork(source, { memberName: 'fork' })).rejects.toThrow(/changed/i)
  expect(manager.hasReaders(source)).toBe(false)
  expect(readFileSync(join(source.path, 'input'), 'utf8')).toBe('late write')
  expect(readdirSync(privateDir)).toEqual([basename(source.path)])
})

it('fails closed when a workspace is swapped during release verification', async () => {
  const { swarm } = setup()
  const manager = swarm.workspaces
  const ws = await manager.create({ memberName: 'owner', kind: 'share', paths: ['input'] })
  await expect(
    manager.remove(ws, async () => {
      await expect(manager.fork(ws, { memberName: 'race' })).rejects.toThrow(/released/)
      renameSync(ws.path, ws.path + '-retained')
      mkdirSync(ws.path)
      writeFileSync(join(ws.path, 'new-owner'), 'not ours')
    }),
  ).rejects.toThrow(/changed/)
  expect(readFileSync(join(ws.path, 'new-owner'), 'utf8')).toBe('not ours')
})

it.each(['uncertain', 'dirty'])(
  'retains %s work and reports its location after a failed delivery',
  async (failure) => {
    const { adapter, addCopy, swarm } = setup()
    let allocated = ''
    vi.spyOn(adapter, 'deliverTurn').mockImplementationOnce((member) => {
      allocated = member.workspace!.path
      if (failure === 'dirty') writeFileSync(join(allocated, 'input'), 'private work')
      throw new Error('turn interrupted')
    })
    Object.assign(adapter, { isMemberStopped: () => failure === 'dirty' })
    const result = await addCopy('broken')
    expect(result.ok).toBe(false)
    expect(swarm.board.member('broken')).toBeNull()
    expect(existsSync(allocated)).toBe(true)
    expect(readFileSync(join(allocated, 'input'), 'utf8')).toBe(
      failure === 'dirty' ? 'private work' : 'project',
    )
    expect('reason' in result && result.reason).toContain(allocated)
  },
)

it('rejects hard-linked files and invalid duplicate private roots without publication', async () => {
  const { root, add, addSource, swarm } = setup()
  linkSync(join(root, 'input'), join(root, 'second-link'))
  expect(await add('linked', { workspace: 'share', paths: ['input'] })).toMatchObject({ ok: false })
  rmSync(join(root, 'second-link'))
  const [first] = await addSource()
  swarm.board.updateMemberMetadata('source', { workspaces: [first, first] })
  expect(await add('invalid', { fork: 'source' })).toMatchObject({ ok: false })
  expect(swarm.board.member('invalid')).toBeNull()
})

it('rechecks earlier allocations before publishing a multi-root fork', async () => {
  const { swarm, add, addSource } = setup()
  await addSource()
  const fork = swarm.workspaces.fork.bind(swarm.workspaces)
  let firstPath = ''
  vi.spyOn(swarm.workspaces, 'fork').mockImplementation(async (source, options) => {
    const created = await fork(source, options)
    if (firstPath) {
      renameSync(firstPath, firstPath + '-old')
      mkdirSync(firstPath)
      writeFileSync(join(firstPath, 'replacement'), 'keep')
    } else firstPath = created!.path
    return created
  })
  const head = swarm.board.head
  const failed = await add('swapped', { fork: 'source' })
  expect(failed.ok).toBe(false)
  expect(swarm.board.head).toBe(head)
  expect(swarm.board.member('swapped')).toBeNull()
  expect(readFileSync(join(firstPath, 'replacement'), 'utf8')).toBe('keep')
})
