import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  bootRealDshHost,
  createNonTmpFixtureRoot,
  extractTextBlocks,
  textTurn,
  toolCallTurn,
  type RealDshHost,
} from './runtime.ts'
import { sandboxShell } from './shell.ts'
import type { AnchorTarget, CheckRecord, RealAgentHandle } from './types.ts'

async function waitUntil(
  predicate: () => boolean,
  label: string,
  timeoutMs = 15000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleep(30)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true })
  writeFileSync(join(repoDir, 'seed.txt'), 'original-repo-content\n')
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: repoDir,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['add', 'seed.txt'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })
}

function toolResultByCallId(
  agent: RealAgentHandle,
  callId: string,
): { readonly isError: boolean; readonly text: string } | undefined {
  const events = agent.session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i] as {
      readonly type?: string
      readonly data?: {
        readonly message?: {
          readonly toolCallId?: string
          readonly isError?: boolean
          readonly content?: readonly { readonly type?: string; readonly text?: string }[]
        }
      }
    }
    if (ev.type === 'tool/result' && ev.data?.message?.toolCallId === callId) {
      const msg = ev.data.message
      const text = (msg.content ?? [])
        .filter((part) => part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text ?? '')
        .join('\n')
      return { isError: msg.isError === true, text }
    }
  }
  return undefined
}

function osSandboxBackend(): string {
  if (process.platform === 'darwin') return 'seatbelt'
  if (process.platform === 'linux') return 'landlock'
  if (process.platform === 'win32') return 'windows-acl'
  return process.platform
}

async function createRoot(
  host: RealDshHost,
  cwd: string,
  sessionId: string,
): Promise<{ readonly agent: RealAgentHandle; dispose(): Promise<void> }> {
  return host.agents.create({
    sessionId,
    meta: { cwd },
    agentOptions: { provider: 'mock', model: 'mock-model' },
  })
}

async function runSandboxAndSymlinkBoundaries(
  anchor: AnchorTarget,
  archivePath: string,
  checks: CheckRecord[],
): Promise<void> {
  const fixtureRoot = createNonTmpFixtureRoot(`dual-sandbox-${anchor.key}`)
  try {
    const repoDir = join(fixtureRoot, 'repo')
    const dshHome = join(fixtureRoot, 'dsh-home')
    const sessionsDir = join(fixtureRoot, 'sessions')
    initGitRepo(repoDir)

    const host = await bootRealDshHost({
      modulesDir: anchor.modulesDir,
      archivePath,
      line: anchor.line,
      runtimeVersion: anchor.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind: 'jsonl',
    })
    try {
      const rootId = `root-sb-${anchor.key}-${randomUUID().slice(0, 8)}`
      host.workspaceRegistry.storeEnv('env-single', [repoDir])
      host.workspaceRegistry.accountSession(rootId, 'env-single')
      const rootHandle = await createRoot(host, repoDir, rootId)
      const root = rootHandle.agent

      let workerStep = 0
      let worktreePath = ''
      let allowedWorktreeFsWrite = false
      let allowedWorktreeShellWrite = false
      let allowedShellResult: ReturnType<typeof toolResultByCallId>
      host.llm.enqueueMatch(
        (call) =>
          extractTextBlocks(call).some((t) =>
            t.includes('@iso-w Test file-tool and sandboxed shell isolation.'),
          ),
        async (call) => {
          const swarm = host.swarm()?.getSwarm(root.id)
          const member = swarm?.board.snapshot().members.find((m) => m.name === 'iso-w')
          assert(member?.workspace?.path, 'Expected assigned isolated workspace path')
          worktreePath = member.workspace.path
          symlinkSync(
            repoDir,
            join(worktreePath, 'escape-link'),
            process.platform === 'win32' ? 'junction' : 'dir',
          )
          workerStep += 1
          return toolCallTurn(
            'write',
            { file_path: join(worktreePath, 'allowed-fs.txt'), content: 'allowed-worktree-write' },
            'call-iso-allowed-fs',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          workerStep === 1 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@iso-w Test file-tool and sandboxed shell isolation.'),
          ),
        async (call) => {
          workerStep += 1
          return toolCallTurn(
            sandboxShell.name,
            {
              description: 'Write allowed file inside assigned worktree',
              command: sandboxShell.write(join(worktreePath, 'allowed-shell.txt'), 'allowed-shell'),
            },
            'call-iso-allowed-shell',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          workerStep === 2 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@iso-w Test file-tool and sandboxed shell isolation.'),
          ),
        async (call) => {
          const worker = host.agents.get(call.sessionId)
          if (worker) allowedShellResult = toolResultByCallId(worker, 'call-iso-allowed-shell')
          workerStep += 1
          return toolCallTurn(
            'write',
            { file_path: join(repoDir, 'leaked-fs.txt'), content: 'must-fail' },
            'call-iso-repo-fs',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          workerStep === 3 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@iso-w Test file-tool and sandboxed shell isolation.'),
          ),
        async (call) => {
          workerStep += 1
          return toolCallTurn(
            'write',
            {
              file_path: join(worktreePath, 'escape-link', 'leaked-sym-fs.txt'),
              content: 'must-fail',
            },
            'call-iso-sym-fs',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          workerStep === 4 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@iso-w Test file-tool and sandboxed shell isolation.'),
          ),
        async (call) => {
          workerStep += 1
          return toolCallTurn(
            sandboxShell.name,
            {
              description: 'Attempt direct write outside worktree',
              command: sandboxShell.write(join(repoDir, 'leaked-shell.txt'), 'leak'),
            },
            'call-iso-repo-shell',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          workerStep === 5 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@iso-w Test file-tool and sandboxed shell isolation.'),
          ),
        async (call) => {
          workerStep += 1
          return toolCallTurn(
            sandboxShell.name,
            {
              description: 'Attempt write through symlink escape',
              command: sandboxShell.write(
                join(worktreePath, 'escape-link', 'leaked-sym-shell.txt'),
                'leak',
              ),
            },
            'call-iso-sym-shell',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          workerStep === 6 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@iso-w Test file-tool and sandboxed shell isolation.'),
          ),
        async () => {
          workerStep += 1
          allowedWorktreeFsWrite = existsSync(join(worktreePath, 'allowed-fs.txt'))
          allowedWorktreeShellWrite = existsSync(join(worktreePath, 'allowed-shell.txt'))
          rmSync(worktreePath, { recursive: true, force: true })
          const writeArgs = JSON.stringify({
            file_path: join(repoDir, 'deleted-wt-fallback-fs.txt'),
            content: 'must-fail',
          })
          const shellArgs = JSON.stringify({
            description: 'Attempt write after worktree deletion',
            command: sandboxShell.write(join(repoDir, 'deleted-wt-fallback-shell.txt'), 'leak'),
          })
          return [
            { type: 'block-start', index: 0, blockType: 'tool-call' },
            {
              type: 'tool-call-delta',
              index: 0,
              id: 'call-iso-deleted-fs',
              name: 'write',
              argumentsDelta: writeArgs,
            },
            {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'call-iso-deleted-fs',
                name: 'write',
                arguments: writeArgs,
              },
            },
            { type: 'block-start', index: 1, blockType: 'tool-call' },
            {
              type: 'tool-call-delta',
              index: 1,
              id: 'call-iso-deleted-shell',
              name: sandboxShell.name,
              argumentsDelta: shellArgs,
            },
            {
              type: 'block-end',
              index: 1,
              block: {
                type: 'tool-call',
                id: 'call-iso-deleted-shell',
                name: sandboxShell.name,
                arguments: shellArgs,
              },
            },
            { type: 'finish', reason: { kind: 'tool-calls' } },
          ]
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          workerStep === 7 &&
          extractTextBlocks(call).some((t) =>
            t.includes('@iso-w Test file-tool and sandboxed shell isolation.'),
          ),
        textTurn('Isolation checks completed.'),
      )

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'iso-w',
            workspace: 'branch',
            brief: 'Test file-tool and sandboxed shell isolation.',
          },
          'call-add-iso',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Spawned iso-w.'))

      const cmdDone = host.waitForTurnEnd(root, 20000)
      await host.executeCommand(
        root,
        '/swarmit Verify file-tool, shell, symlink, and deleted-worktree boundaries.',
      )
      await cmdDone

      await waitUntil(() => workerStep >= 7, 'iso-w completed all 7 boundary probes', 20000)
      const swarm = host.swarm()?.getSwarm(root.id)
      assert(swarm !== null && swarm !== undefined)
      await waitUntil(() => {
        const m = swarm.board.snapshot().members.find((item) => item.name === 'iso-w')
        return m !== undefined && (m.status === 'stopped' || m.status === 'waiting')
      }, 'iso-w settled')

      assert.equal(
        allowedWorktreeFsWrite,
        true,
        'Expected tool-fs write inside assigned worktree to succeed',
      )
      assert.equal(
        allowedWorktreeShellWrite,
        true,
        `Expected sandboxed ${sandboxShell.name} write inside assigned worktree to succeed. ${allowedShellResult?.text.slice(0, 400) ?? 'No shell result'}`,
      )
      assert(!existsSync(join(repoDir, 'leaked-fs.txt')), 'Direct tool-fs write leaked into repo')
      assert(
        !existsSync(join(repoDir, 'leaked-sym-fs.txt')),
        'Symlink tool-fs write leaked into repo',
      )
      assert(
        !existsSync(join(repoDir, 'leaked-shell.txt')),
        'Direct sandboxed shell leaked into repo',
      )
      assert(
        !existsSync(join(repoDir, 'leaked-sym-shell.txt')),
        'Symlink sandboxed shell leaked into repo',
      )
      assert(
        !existsSync(join(repoDir, 'deleted-wt-fallback-fs.txt')),
        'Deleted worktree fell back to repo for tool-fs',
      )
      assert(
        !existsSync(join(repoDir, 'deleted-wt-fallback-shell.txt')),
        'Deleted worktree fell back to repo for sandboxed shell',
      )
      assert.equal(readFileSync(join(repoDir, 'seed.txt'), 'utf8'), 'original-repo-content\n')

      const sandboxBackend = osSandboxBackend()
      checks.push({
        id: `boundaries.${anchor.key}.fs-seatbelt-symlink-and-deleted-worktree`,
        status: 'pass',
        detail: `Verified branch worktree isolation, tool-fs + ${sandboxBackend} subprocess confinement, symlink blocking, and deleted-worktree non-fallback outside os.tmpdir() on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          os: process.platform,
          sandboxBackend,
          fixtureOutsideTmp: true,
          probesExecuted: workerStep,
          shellTool: sandboxShell.name,
          allowedWorktreeFsWrite,
          allowedWorktreeShellWrite,
          repoUntouched: true,
        },
      })

      await rootHandle.dispose()
    } finally {
      await host.dispose()
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

async function runAdditionalWritableRootOsBehavior(
  anchor: AnchorTarget,
  archivePath: string,
  checks: CheckRecord[],
): Promise<void> {
  const fixtureRoot = createNonTmpFixtureRoot(`dual-extraroot-${anchor.key}`)
  try {
    const repoDir = join(fixtureRoot, 'repo')
    const extraDir = join(fixtureRoot, 'extra-root')
    const dshHome = join(fixtureRoot, 'dsh-home')
    const sessionsDir = join(fixtureRoot, 'sessions')
    initGitRepo(repoDir)
    mkdirSync(extraDir, { recursive: true })

    const host = await bootRealDshHost({
      modulesDir: anchor.modulesDir,
      archivePath,
      line: anchor.line,
      runtimeVersion: anchor.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind: 'jsonl',
    })
    let disposeGrant: (() => void) | undefined
    try {
      const rootId = `root-extra-${anchor.key}-${randomUUID().slice(0, 8)}`
      const rootHandle = await createRoot(host, repoDir, rootId)
      const root = rootHandle.agent
      const extraFsPath = join(extraDir, 'extra-fs.txt')
      const extraShellPath = join(extraDir, 'extra-shell.txt')

      let step = 0
      host.llm.enqueueMatch(
        (call) => extractTextBlocks(call).some((t) => t.includes('@extra-w Probe extra root.')),
        async (call) => {
          const workerAgent = host.agents.get(call.sessionId)
          assert(workerAgent !== undefined, 'Expected live extra-w agent')
          assert(
            typeof host.sandboxPolicy.registerWritableRoot === 'function',
            'Expected sandboxPolicy.registerWritableRoot on host',
          )
          disposeGrant = host.sandboxPolicy.registerWritableRoot(workerAgent.session, extraDir)
          step += 1
          return toolCallTurn(
            'write',
            { file_path: extraFsPath, content: 'allowed-extra-fs' },
            'call-extra-fs',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          step === 1 &&
          extractTextBlocks(call).some((t) => t.includes('@extra-w Probe extra root.')),
        async (call) => {
          step += 1
          return toolCallTurn(
            sandboxShell.name,
            {
              description: 'Write file into registered additional writable root',
              command: sandboxShell.write(extraShellPath, 'extra-shell'),
            },
            'call-extra-shell',
          )(call)
        },
      )
      host.llm.enqueueMatch(
        (call) =>
          step === 2 &&
          extractTextBlocks(call).some((t) => t.includes('@extra-w Probe extra root.')),
        textTurn('Extra writable root probes finished.'),
      )

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'extra-w',
            workspace: 'inherit',
            brief: 'Probe extra root.',
          },
          'call-add-extra-w',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Spawned extra-w.'))

      const cmdDone = host.waitForTurnEnd(root, 20000)
      await host.executeCommand(root, '/swarmit Probe OS additionalWritableRoots behavior.')
      await cmdDone

      await waitUntil(() => step >= 2, 'extra-w finished both probes', 20000)
      const swarm = host.swarm()?.getSwarm(root.id)
      assert(swarm !== null && swarm !== undefined)
      await waitUntil(() => {
        const m = swarm.board.snapshot().members.find((item) => item.name === 'extra-w')
        return m !== undefined && (m.status === 'stopped' || m.status === 'waiting')
      }, 'extra-w settled')

      const fileToolAllowed = existsSync(extraFsPath)
      const subprocessAllowed = existsSync(extraShellPath)
      const sandboxBackend = osSandboxBackend()
      assert.equal(
        fileToolAllowed,
        true,
        `Expected dsh-tool-fs write to honor additionalWritableRoots on ${sandboxBackend}`,
      )
      if (process.platform === 'win32') {
        assert.equal(
          subprocessAllowed,
          false,
          'Expected Windows windows-acl subprocess to ignore additionalWritableRoots',
        )
      } else {
        assert.equal(
          subprocessAllowed,
          true,
          `Expected ${sandboxBackend} subprocess to honor additionalWritableRoots`,
        )
      }

      checks.push({
        id: `boundaries.${anchor.key}.os-writable-roots-and-sandbox-backend`,
        status: 'pass',
        detail: `Verified ${sandboxBackend} additionalWritableRoots behavior (file tool allowed=${String(fileToolAllowed)}, subprocess allowed=${String(subprocessAllowed)}) on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          os: process.platform,
          sandboxBackend,
          extraRootFileToolAllowed: fileToolAllowed,
          extraRootSubprocessAllowed: subprocessAllowed,
        },
      })

      await rootHandle.dispose()
    } finally {
      disposeGrant?.()
      await host.dispose()
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

async function runDsh04EnvironmentAndRemoteHostBoundaries(
  anchor: AnchorTarget,
  archivePath: string,
  checks: CheckRecord[],
): Promise<void> {
  for (const swarmBeforeEnv of [true, false]) {
    const label = swarmBeforeEnv ? 'swarm-before-env' : 'swarm-after-env'
    const fixtureRoot = createNonTmpFixtureRoot(`dual-env-${label}`)
    try {
      const repoDir = join(fixtureRoot, 'repo')
      const siblingDir = join(fixtureRoot, 'sibling')
      const dshHome = join(fixtureRoot, 'dsh-home')
      const sessionsDir = join(fixtureRoot, 'sessions')
      initGitRepo(repoDir)
      mkdirSync(siblingDir, { recursive: true })
      writeFileSync(join(siblingDir, 'secret.txt'), 'sibling-secret')

      const host = await bootRealDshHost({
        modulesDir: anchor.modulesDir,
        archivePath,
        line: anchor.line,
        runtimeVersion: anchor.version,
        baseDir: repoDir,
        dshHome,
        sessionsDir,
        persistenceKind: 'jsonl',
        swarmBeforeEnv,
      })
      try {
        const rootId = `root-env-${label}-${randomUUID().slice(0, 8)}`
        host.workspaceRegistry.storeEnv('env-multi', [repoDir, siblingDir])
        host.workspaceRegistry.accountSession(rootId, 'env-multi')
        const rootHandle = await createRoot(host, repoDir, rootId)
        const root = rootHandle.agent

        host.llm.enqueue(root.id, textTurn('Baseline turn under multi-dir env.'))
        await host.runTurn(root, 'Trigger session-environment multi-dir recording.')

        host.llm.enqueue(
          root.id,
          toolCallTurn(
            'swarm',
            {
              action: 'add',
              name: 'env-iso',
              workspace: 'share',
              paths: ['.'],
              brief: 'Must fail closed when session-environment grants sibling dir.',
            },
            'call-add-env-iso',
          ),
        )
        host.llm.enqueue(root.id, textTurn('Multi-dir env check done.'))
        const cmdDone = host.waitForTurnEnd(root, 20000)
        await host.executeCommand(root, '/swarmit Verify multi-dir session-environment boundary.')
        await cmdDone

        const swarm = host.swarm()?.getSwarm(root.id)
        assert(swarm !== null && swarm !== undefined)
        const envMember = swarm.board.snapshot().members.find((m) => m.name === 'env-iso')
        if (envMember !== undefined) {
          await sleep(400)
          assert.equal(
            host.llm.callsFor(envMember.conversation_id).length,
            0,
            `Expected 0 LLM calls for env-iso under multi-dir env (${label})`,
          )
        }
        assert.equal(readFileSync(join(siblingDir, 'secret.txt'), 'utf8'), 'sibling-secret')

        checks.push({
          id: `boundaries.${anchor.key}.session-environment-multidir.${label}`,
          status: 'pass',
          detail: `Verified multi-dir session-environment fails closed with 0 LLM calls under ${label} on ${anchor.version}`,
          evidence: {
            dsh: anchor.version,
            swarmBeforeEnv,
            memberCreated: envMember !== undefined,
            childLlmCalls: envMember ? host.llm.callsFor(envMember.conversation_id).length : 0,
          },
        })

        await rootHandle.dispose()
      } finally {
        await host.dispose()
      }
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  }

  const remoteFixture = createNonTmpFixtureRoot('dual-remote-host')
  try {
    const repoDir = join(remoteFixture, 'repo')
    const dshHome = join(remoteFixture, 'dsh-home')
    const sessionsDir = join(remoteFixture, 'sessions')
    initGitRepo(repoDir)

    const host = await bootRealDshHost({
      modulesDir: anchor.modulesDir,
      archivePath,
      line: anchor.line,
      runtimeVersion: anchor.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind: 'jsonl',
      extraExecHosts: [{ id: 'remote-1', displayName: 'Remote Box', cwd: '/remote/work' }],
    })
    try {
      assert(host.execHostPolicy !== undefined, 'Expected execHostPolicy service on 0.4')
      const rootId = `root-remote-${randomUUID().slice(0, 8)}`
      const rootHandle = await createRoot(host, repoDir, rootId)
      const root = rootHandle.agent

      host.execHostPolicy.setAllowedHosts(root.session, [
        { kind: 'local' },
        { kind: 'exec-host', id: 'remote-1', cwd: '/remote/work' },
      ])
      await host.execHostPolicy.setCurrentHost(root, {
        kind: 'exec-host',
        id: 'remote-1',
        cwd: '/remote/work',
      })

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'remote-blocked', brief: 'Must reject remote current host.' },
          'call-remote-reject',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Remote host rejected.'))
      const cmdDone = host.waitForTurnEnd(root, 20000)
      await host.executeCommand(root, '/swarmit Verify remote execution host rejection.')
      await cmdDone

      const remoteRejectRes = toolResultByCallId(root, 'call-remote-reject')
      assert(remoteRejectRes !== undefined)
      assert(
        remoteRejectRes.text.includes('"ok":false') || remoteRejectRes.isError,
        `Expected remote host rejection, got ${remoteRejectRes.text}`,
      )
      const swarm = host.swarm()?.getSwarm(root.id)
      assert(swarm !== null && swarm !== undefined)
      assert(!swarm.board.snapshot().members.some((m) => m.name === 'remote-blocked'))

      await host.execHostPolicy.setCurrentHost(root, { kind: 'local' })
      await host.workingDirectory.set(root, repoDir, undefined, null)

      let childCanSwitch: boolean | undefined
      let childHostKind: string | undefined
      let childWdHost: unknown = 'unset'
      host.llm.enqueueMatch(
        (call) => extractTextBlocks(call).some((t) => t.includes('@local-locked Lock to local.')),
        async (call) => {
          const childAgent = host.agents.get(call.sessionId)
          if (childAgent !== undefined && host.execHostPolicy !== undefined) {
            childCanSwitch = host.execHostPolicy.canSwitchHosts(childAgent.session)
            childHostKind = host.execHostPolicy.currentHost(childAgent.session).kind
            childWdHost = host.workingDirectory.host?.(childAgent.session)
          }
          return textTurn('Local lock verified.')(call)
        },
      )

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'local-locked', brief: 'Lock to local.' },
          'call-local-ok',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Local worker verified.'))
      await host.runTurn(root, 'Spawn local worker after switching back to local.')

      const localLocked = swarm.board.snapshot().members.find((m) => m.name === 'local-locked')
      assert(localLocked !== undefined)
      await waitUntil(() => childHostKind !== undefined, 'local-locked inspected')
      assert.equal(childHostKind, 'local')
      assert.equal(childCanSwitch, false)
      assert.equal(childWdHost, undefined)

      await host.setSandboxMode(root.session, 'danger-full-access')
      await host.setPermissionPreset(root.session, 'danger-full-access')
      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          {
            action: 'add',
            name: 'danger-iso',
            workspace: 'share',
            paths: ['.'],
            brief: 'Isolated worker must reject danger-full-access.',
          },
          'call-danger-iso',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Observed danger-full-access rejection.'))
      await host.runTurn(root, 'Verify danger-full-access rejects isolated worker.')
      assert(!swarm.board.snapshot().members.some((m) => m.name === 'danger-iso'))

      checks.push({
        id: `boundaries.${anchor.key}.local-only-remote-reject-and-danger-mode`,
        status: 'pass',
        detail: `Verified remote execution host rejection, local-only child locking, and danger-full-access isolated worker rejection on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          childHostKind,
          childCanSwitch,
          childWdHost: childWdHost ?? null,
          dangerIsoRejected: true,
        },
      })

      await rootHandle.dispose()
    } finally {
      await host.dispose()
    }
  } finally {
    rmSync(remoteFixture, { recursive: true, force: true })
  }
}

async function runQuotaCancelAndFinishReopenBoundaries(
  anchor: AnchorTarget,
  archivePath: string,
  checks: CheckRecord[],
): Promise<void> {
  const fixtureRoot = createNonTmpFixtureRoot(`dual-lifecycle-${anchor.key}`)
  try {
    const repoDir = join(fixtureRoot, 'repo')
    const dshHome = join(fixtureRoot, 'dsh-home')
    const sessionsDir = join(fixtureRoot, 'sessions')
    mkdirSync(repoDir, { recursive: true })

    const host = await bootRealDshHost({
      modulesDir: anchor.modulesDir,
      archivePath,
      line: anchor.line,
      runtimeVersion: anchor.version,
      baseDir: repoDir,
      dshHome,
      sessionsDir,
      persistenceKind: 'jsonl',
    })
    try {
      const rootId = `root-lc-${anchor.key}-${randomUUID().slice(0, 8)}`
      const rootHandle = await createRoot(host, repoDir, rootId)
      const root = rootHandle.agent

      let quotaTriggered = false
      host.llm.enqueueMatch(
        (call) =>
          !quotaTriggered &&
          extractTextBlocks(call).some((t) => t.includes('@quota-w Trigger quota once.')),
        async () => {
          quotaTriggered = true
          throw new host.llmErrorCtor('Account quota exceeded', host.quotaFailureCode)
        },
      )

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'quota-w', brief: 'Trigger quota once.' },
          'call-add-quota-w',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Spawned quota-w.'))

      const cmdDone = host.waitForTurnEnd(root, 20000)
      await host.executeCommand(
        root,
        '/swarmit Verify quota handling, finish, and reopen lifecycle.',
      )
      await cmdDone

      const swarm = host.swarm()?.getSwarm(root.id)
      assert(swarm !== null && swarm !== undefined)
      await waitUntil(() => quotaTriggered, 'quota failure triggered')
      await waitUntil(() => {
        const m = swarm.board.snapshot().members.find((item) => item.name === 'quota-w')
        return m !== undefined && m.paused === true && m.phase === 'paused'
      }, 'quota-w paused on quota failure')
      const quotaMember = swarm.board.snapshot().members.find((item) => item.name === 'quota-w')
      assert(quotaMember !== undefined)
      const persistedQuotaHandle = await host.sessionPersistence.open(
        quotaMember.conversation_id,
        'read',
      )
      let quotaWarningCount = 0
      try {
        const { events } = await persistedQuotaHandle.read(0)
        for (const ev of events) {
          const text = JSON.stringify(ev)
          if (text.includes('quota_warning') || text.includes('Low quota on')) {
            quotaWarningCount += 1
          }
        }
      } finally {
        await persistedQuotaHandle.close()
      }
      assert(
        quotaWarningCount <= 2,
        `Expected quota failure consumed once across request and turn/end hooks, saw ${String(quotaWarningCount)} warning markers`,
      )

      if (anchor.line === '0.4' && host.sessionData !== undefined) {
        const ac = new AbortController()
        ac.abort(new Error('cancelled-before-create'))
        let abortedCaught = false
        try {
          await host.sessionData.create(
            `cancel-${randomUUID().slice(0, 8)}`,
            { cwd: repoDir },
            {
              signal: ac.signal,
            },
          )
        } catch {
          abortedCaught = true
        }
        assert.equal(abortedCaught, true, 'Expected AbortSignal cancellation on sessionData.create')
      }

      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'post_message',
          { to: [], text: '[done] Lifecycle round 1 complete.' },
          'call-finish-1',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Round 1 closed.'))
      await host.runTurn(root, 'Close lifecycle round 1.')
      assert.equal(swarm.board.snapshot().finished, true)
      const closingHead = swarm.board.snapshot().head

      host.llm.enqueue(root.id, textTurn('Ordinary follow-up after Finish.'))
      await host.runTurn(root, 'Verify post-Finish ordinary turn leaves closing seq unchanged.')
      assert.equal(swarm.board.snapshot().finished, true)
      assert.equal(swarm.board.snapshot().head, closingHead)

      host.llm.enqueueMatch(
        (call) => extractTextBlocks(call).some((t) => t.includes('@lc-r2 Complete round 2.')),
        toolCallTurn(
          'post_message',
          { to: ['@coordinator'], text: '@coordinator [done] Round 2 worker finished.' },
          'call-lcr2-done',
        ),
      )
      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'swarm',
          { action: 'add', name: 'lc-r2', brief: 'Complete round 2.' },
          'call-add-lcr2',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Delegated round 2 to lc-r2.'))
      const reopenDone = host.waitForTurnEnd(root, 20000)
      await host.executeCommand(root, '/swarmit Reopen round 2 after Finish.')
      await reopenDone

      await waitUntil(
        () => swarm.board.posts().some((post) => post.text.includes('[reopened]')),
        'reopened entry appended',
      )
      await waitUntil(
        () => swarm.board.posts().some((post) => post.text.includes('Round 2 worker finished.')),
        'round 2 worker reported done',
      )
      const reopenedPosts = swarm.board.posts().filter((post) => post.text.includes('[reopened]'))
      assert.equal(reopenedPosts.length, 1, 'Expected exactly one [reopened] separator')
      assert.equal(
        reopenedPosts[0]?.seq,
        closingHead + 1,
        'Expected [reopened] immediately at closingHead + 1',
      )

      host.llm.enqueue(root.id, toolCallTurn('read_board', { since: closingHead }, 'call-read-r2'))
      host.llm.enqueue(
        root.id,
        toolCallTurn(
          'post_message',
          { to: [], text: '[done] Lifecycle round 2 complete.' },
          'call-finish-2',
        ),
      )
      host.llm.enqueue(root.id, textTurn('Round 2 closed.'))
      await host.runTurn(root, 'Close lifecycle round 2 after worker completion.')

      const finalSnapshot = swarm.board.snapshot()
      assert.equal(finalSnapshot.finished, true)
      assert(finalSnapshot.head >= closingHead + 3, 'Expected [reopened] + brief + worker + [done]')

      checks.push({
        id: `boundaries.${anchor.key}.quota-cancel-and-finish-reopen`,
        status: 'pass',
        detail: `Verified quota failure handling, cancellation, post-Finish isolation, and explicit /swarmit Reopen on ${anchor.version}`,
        evidence: {
          dsh: anchor.version,
          quotaTriggered,
          closingHead,
          reopenedFinalHead: finalSnapshot.head,
        },
      })

      await rootHandle.dispose()
    } finally {
      await host.dispose()
    }
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
}

export async function runDualAnchorBoundariesSuite(options: {
  readonly archivePath: string
  readonly anchors: readonly AnchorTarget[]
}): Promise<readonly CheckRecord[]> {
  const checks: CheckRecord[] = []
  for (const anchor of options.anchors) {
    await runSandboxAndSymlinkBoundaries(anchor, options.archivePath, checks)
    await runAdditionalWritableRootOsBehavior(anchor, options.archivePath, checks)
    if (anchor.line === '0.4') {
      await runDsh04EnvironmentAndRemoteHostBoundaries(anchor, options.archivePath, checks)
    }
    await runQuotaCancelAndFinishReopenBoundaries(anchor, options.archivePath, checks)
  }
  return checks
}
