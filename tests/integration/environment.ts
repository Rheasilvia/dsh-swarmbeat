import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function createProfileHome(client: 'web' | 'desktop') {
  const temp = process.platform === 'win32' ? (process.env['RUNNER_TEMP'] ?? tmpdir()) : tmpdir()
  return mkdtempSync(join(realpathSync.native(temp), 'swarmbeat-' + client + '-'))
}

export function isolatedEnvironment(home: string, url: string) {
  const env = {
    PATH: process.env['PATH'],
    HOME: home,
    DSH_HOME: join(home, '.dsh'),
    DSH_AGENTS_HOME: join(home, '.agents'),
    DSH_TELEMETRY_DISABLED: '1',
    SSH_CONNECTION: '127.0.0.1 55555 127.0.0.1 22',
    DEEPSEEK_API_KEY: 'local-model-only',
    DEEPSEEK_BASE_URL: url,
  }
  if (process.platform !== 'win32') return env
  const local = join(home, 'AppData', 'Local')
  const roaming = join(home, 'AppData', 'Roaming')
  const temp = join(local, 'Temp')
  for (const dir of [temp, roaming]) mkdirSync(dir, { recursive: true })
  return {
    ...env,
    SystemRoot: process.env['SystemRoot'],
    ComSpec: process.env['ComSpec'],
    PATHEXT: process.env['PATHEXT'],
    USERPROFILE: home,
    APPDATA: roaming,
    LOCALAPPDATA: local,
    TMP: temp,
    TEMP: temp,
  }
}

export function checkArchiveSource(source: string | undefined, archive: string) {
  assert(source && source.startsWith('file:'))
  const path = source.startsWith('file://') ? fileURLToPath(source) : source.slice(5)
  assert.equal(resolve(path), archive)
}

export function detectDshStorageBackend(dshHome: string): 'sqlite' | 'jsonl' {
  return existsSync(join(dshHome, 'sessions.sqlite')) ? 'sqlite' : 'jsonl'
}
