import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createProfileHome } from './environment.ts'

it.each(['web', 'desktop'] as const)(
  'isolates %s profiles from a parent package with the same name as the plugin',
  (client) => {
    const parent = mkdtempSync(join(tmpdir(), 'swarmbeat-checkout-'))
    const name = 'dsh-swarmbeat'
    try {
      writeFileSync(
        join(parent, 'package.json'),
        JSON.stringify({ name, exports: './checkout.cjs' }),
      )
      writeFileSync(join(parent, 'checkout.cjs'), '')
      expect(createRequire(join(parent, 'host.cjs')).resolve(name)).toContain('checkout.cjs')
      vi.stubEnv(process.platform === 'win32' ? 'RUNNER_TEMP' : 'TMPDIR', parent)
      const home = createProfileHome(client)
      expect(() => createRequire(join(home, 'host.cjs')).resolve(name)).toThrow(
        /Cannot find module/,
      )
    } finally {
      vi.unstubAllEnvs()
      rmSync(parent, { recursive: true, force: true })
    }
  },
)
