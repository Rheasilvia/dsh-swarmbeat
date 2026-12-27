import { errors, type Page } from 'playwright-core'

const navigationTimeout = 45_000
const bootTimeout = 120_000

export function desktopBoot(page: Page) {
  const plugins = page
    .getByRole('navigation', { name: 'Global panels' })
    .getByRole('button', { name: 'Plugins' })
  const boot = page.locator('[data-dsh-boot]')
  const failure = boot.getByText('Failed to load plugins', { exact: true })
  return {
    waitForResult: (timeout: number) => plugins.or(failure).waitFor({ timeout }),
    loading: () => boot.locator('[data-dsh-boot-spinner]').isVisible(),
    failed: () => failure.isVisible(),
  }
}

export async function waitForDesktopBoot(boot: ReturnType<typeof desktopBoot>) {
  const start = Date.now()
  try {
    await boot.waitForResult(navigationTimeout)
  } catch (error) {
    if (!(error instanceof errors.TimeoutError) || !(await boot.loading())) throw error
    console.log('DSH Desktop is still loading plugins after 45s')
    try {
      await boot.waitForResult(bootTimeout - navigationTimeout)
    } catch (cause) {
      if (!(cause instanceof errors.TimeoutError)) throw cause
      throw new Error('DSH Desktop did not show Plugins within 120s of startup', { cause })
    }
  }
  if (await boot.failed()) throw new Error('DSH Desktop failed to load plugins')
  console.log(`DSH Desktop Plugins navigation ready in ${String(Date.now() - start)}ms`)
}
