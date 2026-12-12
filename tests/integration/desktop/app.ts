import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { chromium, type Browser, type Page } from 'playwright-core'
import { z } from 'zod'
import { view } from '../web/scenario.ts'
import type { runtime } from './runtime.ts'

export class Desktop {
  private child?: ChildProcess
  private browser?: Browser
  page?: Page
  readonly errors: string[] = []
  readonly routes = new Set<string>()
  readonly frames: string[] = []
  async start({ app, env, electron }: Awaited<ReturnType<typeof runtime>>) {
    const child = spawn(
      electron,
      ['--remote-debugging-port=0', '--user-data-dir=' + env.DSH_DESKTOP_USER_DATA_DIR, app],
      { env, cwd: app },
    )
    this.child = child
    child.stdout.resume()
    const endpoint = await new Promise<string>((resolve, reject) => {
      let log = ''
      const timer = setTimeout(() => reject(new Error('No Electron debugging endpoint')), 20000)
      child.stderr.on('data', (data: Buffer) => {
        log = (log + data.toString()).slice(-4096)
        const match =
          /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]+)\s/.exec(
            log,
          )
        if (match?.[1]) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
      child.once('exit', () => {
        clearTimeout(timer)
        reject(new Error('Electron exited during startup'))
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    const browser = await chromium.connectOverCDP(endpoint)
    this.browser = browser
    const context = browser.contexts()[0]!
    const page = context.pages()[0] ?? (await context.waitForEvent('page'))
    this.page = page
    page.setDefaultTimeout(15000)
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
    await plugins.waitFor()
    for (const label of ['Continue', 'Close']) {
      if (
        await button(label)
          .waitFor({ timeout: 900 })
          .then(
            () => true,
            () => false,
          )
      )
        await button(label).click()
    }
    return page
  }

  async stop() {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const closed = once(child, 'close')
    const timer = setTimeout(() => child.kill('SIGKILL'), 12000)
    child.kill('SIGTERM')
    try {
      await closed
      await this.browser?.close()
      assert.notEqual(child.signalCode, 'SIGKILL', 'Electron failed to quit normally')
    } finally {
      clearTimeout(timer)
    }
  }
}
