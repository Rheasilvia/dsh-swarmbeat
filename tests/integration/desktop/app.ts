import assert from 'node:assert/strict'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { z } from 'zod'
import { view } from '../web/scenario.ts'
import type { runtime } from './runtime.ts'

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

export class Desktop {
  private application: ElectronApplication | undefined
  page?: Page
  readonly errors: string[] = []
  readonly routes = new Set<string>()
  readonly frames: string[] = []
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
    await page.addLocatorHandler(view(page).button('Continue'), async (notice) => {
      await notice.click()
    })
    page.on('pageerror', (e) => this.errors.push(e.name))
    const session = await context.newCDPSession(page)
    await session.send('Network.enable')
    const streams = new Set<string>()
    session.on('Network.responseReceived', ({ requestId, response }) => {
      if (
        new URL(response.url).pathname === '/api/agy-swarm/events' &&
        response.mimeType === 'text/event-stream'
      )
        streams.add(requestId)
    })
    session.on('Network.eventSourceMessageReceived', ({ requestId, eventName, data }) => {
      if (!streams.has(requestId)) return
      if (eventName === 'snapshot') {
        const snapshot = z.object({ head: z.number() }).safeParse(JSON.parse(data))
        if (snapshot.success) this.frames.push('snapshot #' + snapshot.data.head)
      }
      if (eventName === 'message') {
        const message = z.object({ seq: z.number() }).safeParse(JSON.parse(data))
        if (message.success) this.frames.push('message #' + message.data.seq)
      }
    })
    page.on('response', (r) => {
      const url = new URL(r.url())
      if (url.pathname.startsWith('/api/agy-swarm/'))
        this.routes.add([r.request().method(), url.pathname, r.status()].join(' '))
    })
    await page.waitForURL('dsh-app://app/')
    const { button } = view(page)
    const plugins = page
      .getByRole('navigation', { name: 'Global panels' })
      .getByRole('button', { name: 'Plugins' })
    await plugins.waitFor({ timeout: 45000 })
    if (
      await button('Close')
        .waitFor({ timeout: 900 })
        .then(
          () => true,
          () => false,
        )
    )
      await button('Close').click()
    return page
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
