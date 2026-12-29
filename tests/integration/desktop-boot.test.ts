import { errors } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import { waitForDesktopBoot } from './desktop/boot.ts'

function boot() {
  return {
    waitForResult: vi.fn<(timeout: number) => Promise<void>>().mockResolvedValue(undefined),
    loading: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
    failed: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
  }
}

describe('Desktop host startup before plugin installation', () => {
  it('accepts the normal Plugins navigation without an extra wait', async () => {
    const host = boot()
    await waitForDesktopBoot(host)
    expect(host.waitForResult.mock.calls).toEqual([[45000]])
    expect(host.loading).not.toHaveBeenCalled()
  })

  it('allows a cold host to finish while the DSH boot spinner is visible', async () => {
    const host = boot()
    host.waitForResult.mockRejectedValueOnce(new errors.TimeoutError('still booting'))
    host.loading.mockResolvedValue(true)
    await waitForDesktopBoot(host)
    expect(host.waitForResult.mock.calls).toEqual([[45000], [75000]])
  })

  it('propagates the browser error that interrupts the extended boot wait', async () => {
    const host = boot()
    const error = new Error('web contents destroyed')
    host.loading.mockResolvedValue(true)
    host.waitForResult
      .mockRejectedValueOnce(new errors.TimeoutError('still booting'))
      .mockRejectedValueOnce(error)
    await expect(waitForDesktopBoot(host)).rejects.toBe(error)
    expect(host.waitForResult.mock.calls).toEqual([[45000], [75000]])
  })

  it('does not extend the wait when navigation is missing without the boot spinner', async () => {
    const host = boot()
    const error = new errors.TimeoutError('missing navigation')
    host.waitForResult.mockRejectedValue(error)
    await expect(waitForDesktopBoot(host)).rejects.toBe(error)
    expect(host.waitForResult).toHaveBeenCalledTimes(1)
  })

  it('reports a failed plugin load instead of accepting it as a ready shell', async () => {
    const host = boot()
    host.failed.mockResolvedValue(true)
    await expect(waitForDesktopBoot(host)).rejects.toThrow(/failed to load plugins/i)
    expect(host.waitForResult).toHaveBeenCalledTimes(1)
  })

  it('stops waiting even if the boot spinner never disappears', async () => {
    const host = boot()
    host.loading.mockResolvedValue(true)
    host.waitForResult.mockRejectedValue(new errors.TimeoutError('never ready'))
    await expect(waitForDesktopBoot(host)).rejects.toThrow(/120/)
    expect(host.waitForResult).toHaveBeenCalledTimes(2)
  })

  it('preserves browser errors without retrying', async () => {
    const host = boot()
    const error = new Error('window closed')
    host.waitForResult.mockRejectedValue(error)
    await expect(waitForDesktopBoot(host)).rejects.toBe(error)
    expect(host.loading).not.toHaveBeenCalled()
  })
})
