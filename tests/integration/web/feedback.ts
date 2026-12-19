import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { feedbackEvidence } from './feedback-evidence.ts'
import type { Provider } from './provider.ts'
import { view } from './scenario.ts'

export async function verifyFeedback(
  page: Page,
  model: Provider,
  workspace: string,
  output: string,
) {
  const { activate, bar, button, send, tab, input, text } = view(page)
  const root = () => model.next('coordinator')
  const worker = () => model.next('verifier')
  const park = async (message: string) => {
    const result = await root()
    result.say(message)
    await text(message).waitFor()
    await bar.getByText(/Coordinator waiting/).waitFor()
  }
  await button('Collapse right sidebar').click()
  await activate('/swarmit Check how a revised specification reaches the verifier.')
  const reopened = await root()
  reopened.call('post_message', { text: '@verifier Review the draft.' })
  const active = await worker()
  await park('The draft is under review.')
  await send('Use the corrected dimensions and updated finish.')
  const update = await root()
  update.call('post_message', { text: '@verifier measurement-F41' })
  const first = await root()
  assert.match(first.result, /"seq":15/u)
  first.call('post_message', { text: '@verifier finish-F42' })
  await park('The corrections were forwarded.')
  active.call('swarm', { action: 'status' })
  const next = await worker()
  const notice = next.fresh.filter((s) => s.includes('measurement-F41') || s.includes('finish-F42'))
  assert.equal(notice.length, 1, 'Expected one new combined notice')
  assert.match(
    notice[0] ?? '',
    /#15 @coordinator.*measurement-F41[\s\S]*#16 @coordinator.*finish-F42/u,
  )
  next.call('read_board', { since: 12 })
  const reviewed = await worker()
  assert.match(reviewed.result, /measurement-F41[\s\S]*finish-F42/u)
  assert(!reviewed.fresh.some((s) => s.includes('measurement-F41')))
  console.log('OK working feedback')
  const instruction = 'Stop the verifier now and leave it paused.'
  await send(instruction)
  const stop = await root()
  stop.call('swarm', { action: 'interrupt', name: 'verifier', instruction })
  const stopped = await root()
  assert.match(stopped.result, /"state":"paused"/u)
  stopped.call('post_message', { text: '@verifier keep-F43 for the next review' })
  ;(await root()).say('The verifier is paused.')
  await text('The verifier is paused.').waitFor()
  await button('@verifier paused').waitFor()
  model.idle()
  await send('Resume the verifier with the retained corrections.')
  const resume = await root()
  resume.call('swarm', { action: 'resume', name: 'verifier' })
  const resumed = await worker()
  assert.equal(resumed.fresh.filter((s) => s.includes('keep-F43')).length, 1)
  assert(!resumed.fresh.some((s) => s.includes('measurement-F41')))
  await park('The verifier resumed.')
  console.log('OK explicit resume')
  resumed.call('read_board', { since: 16 })
  const publish = await worker()
  const path = 'feedback.md'
  writeFileSync(join(workspace, path), 'Initial preview')
  publish.call('stage_artifact', { path, title: 'HEAD v6' })
  const staged = await worker()
  const revision = Number(/"revision":(\d+)/u.exec(staged.result)?.[1])
  assert(Number.isSafeInteger(revision))
  await button('Open Swarm Board').click()
  await tab('Stage').click()
  const meta = page.getByTestId('swarm-stage-meta-bar')
  await meta.getByText('@verifier', { exact: true }).waitFor()
  await meta.getByText('r' + revision, { exact: true }).waitFor()
  await input.fill('Preserve my notes')
  const cite = page.getByTestId('swarm-stage-cite')
  await cite.click()
  const oldDraft = await input.innerText()
  assert(oldDraft.includes('r' + revision + ', @verifier'))
  writeFileSync(join(workspace, path), 'Revised preview with corrected dimensions')
  await meta.getByText('Updated', { exact: true }).waitFor()
  await meta.getByText('r' + (revision + 1), { exact: true }).waitFor()
  await page.getByTestId('swarm-stage-artifact-tab').filter({ hasText: 'HEAD v6' }).waitFor()
  assert.equal(await input.innerText(), oldDraft)
  await page.getByTestId('swarm-stage-pop-out').click()
  const pip = page.getByTestId('swarm-stage-pip-window')
  const restore = page.getByTestId('swarm-stage-pip-expand-chip')
  await restore.or(pip).first().waitFor()
  if (await restore.isVisible()) await restore.click()
  await pip.getByText('Updated', { exact: true }).waitFor()
  await pip
    .getByText('r' + (revision + 1), { exact: true })
    .first()
    .waitFor()
  await pip.getByRole('button', { name: 'Cite', exact: true }).press('Enter')
  const newDraft = await input.innerText()
  assert(
    newDraft.startsWith(oldDraft.trimEnd()) &&
      newDraft.includes('r' + (revision + 1) + ', @verifier'),
  )
  await cite.click()
  assert.equal(await input.innerText(), newDraft)
  await page.screenshot({
    path: join(output, 'feedback.png'),
    animations: 'disabled',
    mask: [page.getByText(/token=|\/Users\/|\/tmp\/|\/home\//)],
  })
  if (await restore.isVisible()) await restore.click()
  await page.getByTestId('swarm-stage-pip-expand').click()
  await meta.getByText('@verifier', { exact: true }).waitFor()
  staged.call('post_message', { text: '@coordinator [done] Applied the corrections.' })
  ;(await worker()).say('Verification complete.')
  ;(await root()).call('read_board', { since: 12 })
  ;(await root()).call('stage_artifact', { path, title: 'HEAD v7' })
  const final = await root()
  assert(final.result.includes('"revision":' + (revision + 2)))
  await meta.getByText('@coordinator', { exact: true }).waitFor()
  await meta.getByText('r' + (revision + 2), { exact: true }).waitFor()
  await pip.getByTestId('swarm-stage-artifact-tab').filter({ hasText: 'HEAD v7' }).waitFor()
  await pip.getByText('Revised preview with corrected dimensions', { exact: true }).waitFor()
  assert.equal(await input.innerText(), newDraft)
  await page.getByTestId('swarm-stage-pip-dock').click()
  await page
    .getByTestId('swarm-stage-meta-bar')
    .getByText('@coordinator', { exact: true })
    .waitFor()
  assert.equal(await input.innerText(), newDraft)
  final.call('post_message', { text: '[done] Feedback verified.' })
  ;(await root()).say('The feedback check is complete.')
  await text('The feedback check is complete.').waitFor()
  await bar.waitFor({ state: 'hidden' })
  model.idle()
  return {
    member: 'verifier',
    ...feedbackEvidence(workspace),
    readBack: [15, 16],
    combined: [15, 16],
    resumed: [17],
    stage: [
      { revision, title: 'HEAD v6', member: 'verifier' },
      { revision: revision + 1, title: 'HEAD v6', member: 'verifier', source: 'refresh' },
      { revision: revision + 2, title: 'HEAD v7', member: 'coordinator' },
    ],
    originalDraft: oldDraft,
    revisedDraft: newDraft,
    draftPreserved: true,
  }
}
