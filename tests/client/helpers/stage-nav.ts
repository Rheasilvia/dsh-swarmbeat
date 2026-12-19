import { screen, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

export async function findBoardStageItem(
  user: UserEvent,
  artifactId: string,
): Promise<HTMLElement> {
  if (screen.queryByTestId('swarm-stage-browser-rail') === null) {
    await user.click(screen.getByTestId('swarm-stage-browser-toggle'))
  }
  const rail = screen.getByTestId('swarm-stage-browser-rail')
  let found = within(rail)
    .queryAllByTestId('swarm-stage-browser-item')
    .find((el) => el.dataset['artifactId'] === artifactId)
  if (found !== undefined) return found

  const folderButtons = within(rail).queryAllByTestId('swarm-stage-folder-toggle')
  for (const btn of folderButtons) {
    if (btn.getAttribute('aria-expanded') === 'false') {
      await user.click(btn)
      found = within(rail)
        .queryAllByTestId('swarm-stage-browser-item')
        .find((el) => el.dataset['artifactId'] === artifactId)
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
