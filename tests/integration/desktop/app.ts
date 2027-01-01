import assert from 'node:assert/strict'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { _electron, type ElectronApplication, type Page, type Request } from 'playwright-core'
import { handlePreviewNotice } from '../web/scenario.ts'
import { desktopBoot, waitForDesktopBoot } from './boot.ts'
import type { runtime } from './runtime.ts'
import {
  buildStreamCaptureInitScript,
  CapturedStreamRecordSchema,
  STREAM_CAPTURE_BINDING,
  type StreamFrameRecord,
  type StreamOpenRecord,
} from './stream-capture.ts'

export interface CdpEventStreamRecord {
  readonly status: number
  readonly mimeType: string
  readonly hasSwarmIds: boolean
  readonly swarmIds: readonly string[]
}

function forceTerminate(child: ChildProcess) {
  if (process.platform === 'win32' && child.pid !== undefined) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    return
  }
  child.kill('SIGKILL')
}

type DesktopPhase = 'active' | 'closing'

interface ServerError {
  readonly launch: number
  readonly route: string
  readonly started: DesktopPhase | 'unknown'
  readonly received: DesktopPhase
  readonly contentType: string | null
}

export class Desktop {
  private launches = 0
  readonly serverErrors: ServerError[] = []
  private application: ElectronApplication | undefined
  page?: Page
  readonly errors: string[] = []
  readonly routes = new Set<string>()
  readonly streamOpens: StreamOpenRecord[] = []
  readonly streamFrames: StreamFrameRecord[] = []
  readonly cdpEventStreams: CdpEventStreamRecord[] = []
  keepaliveCount = 0

  async start({ app, env, electron }: Awaited<ReturnType<typeof runtime>>) {
    const application = await _electron.launch({
      executablePath: electron,
      args: ['--user-data-dir=' + env.DSH_DESKTOP_USER_DATA_DIR, app],
      env: Object.fromEntries(
        Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      cwd: app,
      chromiumSandbox: true,
      timeout: 45000,
    })
    this.application = application
    const context = application.context()
    const page = context.pages()[0] ?? (await context.waitForEvent('page'))
    this.page = page
    page.setDefaultTimeout(15000)
    await handlePreviewNotice(page)
    page.on('pageerror', (e) => this.errors.push(e.name))
    await page.exposeFunction(STREAM_CAPTURE_BINDING, (raw: unknown) => {
      const parsed = CapturedStreamRecordSchema.safeParse(raw)
      if (!parsed.success) return
      const record = parsed.data
      if (record.kind === 'open') {
        this.streamOpens.push(record)
        return
      }
      if (record.kind === 'keepalive') {
        this.keepaliveCount += 1
        return
      }
      this.streamFrames.push(record)
    })
    const captureScript = buildStreamCaptureInitScript(STREAM_CAPTURE_BINDING)
    await page.addInitScript(captureScript)
    const session = await context.newCDPSession(page)
    await session.send('Network.enable')
    session.on('Network.responseReceived', ({ response }) => {
      const url = new URL(response.url)
      if (url.pathname === '/api/agy-swarm/events' && response.mimeType === 'text/event-stream') {
        const hasSwarmIds = url.searchParams.has('swarmIds')
        const swarmIds = hasSwarmIds
          ? (url.searchParams.get('swarmIds') ?? '')
              .split(',')
              .map((item) => item.trim())
              .filter((item) => item.length > 0)
          : []
        this.cdpEventStreams.push({
          status: response.status,
          mimeType: response.mimeType,
          hasSwarmIds,
          swarmIds,
        })
      }
    })
    const launch = ++this.launches
    const phase = (): DesktopPhase => (this.application === application ? 'active' : 'closing')
    const started = new WeakMap<Request, DesktopPhase>()
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith('/api/agy-swarm/'))
        started.set(request, phase())
    })
    page.on('response', (r) => {
      const url = new URL(r.url())
      if (!url.pathname.startsWith('/api/agy-swarm/')) return
      const route = [r.request().method(), url.pathname, r.status()].join(' ')
      this.routes.add(route)
      if (r.status() >= 500) {
        this.serverErrors.push({
          launch,
          route,
          started: started.get(r.request()) ?? 'unknown',
          received: phase(),
          contentType: r.headers()['content-type']?.split(';')[0] ?? null,
        })
      }
    })
    await page.waitForURL('dsh-app://app/')
    await page.evaluate(captureScript)
    await waitForDesktopBoot(desktopBoot(page))
    return page
  }

  async verifyQuietHeartbeat(timeoutMs = 25000) {
    const page = this.page
    assert(page && !page.isClosed(), 'Desktop page is not active')
    const deadline = Date.now() + timeoutMs
    let baselineOpens: number | null = this.streamOpens.length > 0 ? this.streamOpens.length : null
    const baselineKeepalives = this.keepaliveCount
    while (Date.now() < deadline) {
      assert.equal(
        await page.getByRole('status').and(page.locator('[data-stream]')).count(),
        0,
        'Unexpected reconnect banner during quiet period',
      )
      assert.equal(
        await page.locator('[data-stream="reconnecting"]').count(),
        0,
        'Unexpected reconnecting state during quiet period',
      )
      if (baselineOpens === null && this.streamOpens.length > 0) {
        baselineOpens = this.streamOpens.length
      } else if (baselineOpens !== null) {
        assert.equal(
          this.streamOpens.length,
          baselineOpens,
          'Unexpected SSE reconnect during quiet period',
        )
      }
      if (this.keepaliveCount > baselineKeepalives) return
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for SSE : keepalive`)
  }

  async stop() {
    const application = this.application
    if (!application) return
    this.application = undefined
    const child = application.process()
    let timer: ReturnType<typeof setTimeout> | undefined
    const closing = application.close()
    void closing.catch(() => undefined)
    try {
      await Promise.race([
        closing,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            forceTerminate(child)
            reject(new Error('Electron timed out while quitting'))
          }, 25000)
        }),
      ])
      assert.equal(child.exitCode, 0, 'Electron failed to quit normally')
    } finally {
      clearTimeout(timer)
    }
  }
}
