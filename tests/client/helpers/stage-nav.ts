import { screen, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

const STAGE_BROWSER_RAIL_NAME = /^(?:Stage Browser|产物浏览器)$/
const STAGE_BROWSER_TOGGLE_NAME = /^(?:Rail|目录)$/

function findStageBrowserItemInRail(
  rail: HTMLElement,
  artifactId: string,
): HTMLElement | undefined {
  return within(rail)
    .queryAllByRole('button')
    .find((el) => el.dataset['artifactId'] === artifactId)
}

export async function findBoardStageItem(
  user: UserEvent,
  artifactId: string,
): Promise<HTMLElement> {
  if (screen.queryByRole('complementary', { name: STAGE_BROWSER_RAIL_NAME }) === null) {
    await user.click(screen.getByRole('button', { name: STAGE_BROWSER_TOGGLE_NAME }))
  }
  const rail = screen.getByRole('complementary', { name: STAGE_BROWSER_RAIL_NAME })
  let found = findStageBrowserItemInRail(rail, artifactId)
  if (found !== undefined) return found

  const folderButtons = within(rail).queryAllByRole('button', { expanded: false })
  for (const btn of folderButtons) {
    if (btn.getAttribute('aria-expanded') === 'false') {
      await user.click(btn)
      found = findStageBrowserItemInRail(rail, artifactId)
      if (found !== undefined) return found
    }
  }
  throw new Error(`Stage browser item not found: ${artifactId}`)
}

export async function selectBoardStageItem(
  user: UserEvent,
  artifactId: string,
): Promise<HTMLElement> {
  const item = await findBoardStageItem(user, artifactId)
  await user.click(item)
  return item
}

export function getArtifactButtons(container: HTMLElement): HTMLElement[] {
  return within(container)
    .getAllByRole('button')
    .filter((el) => el.dataset['artifactId'] !== undefined)
}
