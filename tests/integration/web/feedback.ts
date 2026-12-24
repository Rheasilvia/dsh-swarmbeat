import assert from 'node:assert/strict'
import { globSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { Page } from 'playwright-core'
import { feedbackEvidence } from './feedback-evidence.ts'
import type { Provider } from './provider.ts'
import { view } from './scenario.ts'

function extractSeq(result: string): number {
  const match = /"seq":(\d+)/u.exec(result)
  assert(match?.[1], 'Missing seq in ' + result)
  return Number(match[1])
}

export async function verifyFeedback(
  page: Page,
  model: Provider,
  workspace: string,
  output: string,
) {
  const { activate, bar, button, send, tab, input, text } = view(page)
  const root = () => model.next('coordinator')
  const worker = () => model.next('defaults')
  const park = async (message: string) => {
    const result = await root()
    result.say(message)
    await text(message).waitFor()
    await bar.getByText(/Coordinator waiting/).waitFor()
  }
  await button('Collapse right sidebar').click()
  await activate('/swarmit Check how a revised specification reaches the defaults worker.')
  const reopened = await root()
  reopened.call('post_message', { text: '@defaults Review the draft.' })
  const active = await worker()
  const postedStart = await root()
  const startSeq = extractSeq(postedStart.result)
  postedStart.say('The draft is under review.')
  await text('The draft is under review.').waitFor()
  await bar.getByText(/Coordinator waiting/).waitFor()
  await send('Use the corrected dimensions and updated finish.')
  const update = await root()
  update.call('post_message', { text: '@defaults measurement-F41' })
  const first = await root()
  const f41Seq = extractSeq(first.result)
  first.call('post_message', { text: '@defaults finish-F42' })
  const second = await root()
  const f42Seq = extractSeq(second.result)
  second.say('The corrections were forwarded.')
  await text('The corrections were forwarded.').waitFor()
  await bar.getByText(/Coordinator waiting/).waitFor()
  active.call('swarm', { action: 'status' })
  const next = await worker()
  const notice = next.fresh.filter((s) => s.includes('measurement-F41') || s.includes('finish-F42'))
  assert.equal(notice.length, 1, 'Expected one new combined notice')
  assert.match(
    notice[0] ?? '',
    new RegExp(
      `#${String(f41Seq)} @coordinator.*measurement-F41[\\s\\S]*#${String(f42Seq)} @coordinator.*finish-F42`,
      'u',
    ),
  )
  next.call('read_board', { since: startSeq - 2 })
  const reviewed = await worker()
  assert.match(reviewed.result, /measurement-F41[\s\S]*finish-F42/u)
  assert(!reviewed.fresh.some((s) => s.includes('measurement-F41')))
  console.log('OK working feedback')
  const instruction = 'Stop the defaults worker now and leave it paused.'
  await send(instruction)
  const stop = await root()
  stop.call('swarm', { action: 'interrupt', name: 'defaults', instruction })
  const stopped = await root()
  assert.match(stopped.result, /"state":"paused"/u)
  stopped.call('post_message', { text: '@defaults keep-F43 for the next review' })
  const queued = await root()
  const f43Seq = extractSeq(queued.result)
  queued.say('The defaults worker is paused.')
  await text('The defaults worker is paused.').waitFor()
  await button('@defaults paused').waitFor()
  model.idle()
  await send('Resume the defaults worker with the retained corrections.')
  const resume = await root()
  resume.call('swarm', { action: 'resume', name: 'defaults' })
  const resumed = await worker()
  assert.equal(resumed.fresh.filter((s) => s.includes('keep-F43')).length, 1)
  assert(!resumed.fresh.some((s) => s.includes('measurement-F41')))
  await park('The defaults worker resumed.')
  console.log('OK explicit resume')
  resumed.call('read_board', { since: f42Seq })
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
  await meta.getByText('@defaults', { exact: true }).waitFor()
  await meta.getByText('r' + revision, { exact: true }).waitFor()
  await input.fill('Preserve my notes')
  const cite = page.getByTestId('swarm-stage-cite')
  await cite.click()
  const oldDraft = await input.innerText()
  assert(oldDraft.includes('r' + revision + ', @defaults'))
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
      newDraft.includes('r' + (revision + 1) + ', @defaults'),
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
  await meta.getByText('@defaults', { exact: true }).waitFor()
  staged.call('post_message', { text: '@coordinator [done] Applied the corrections.' })
  ;(await worker()).say('Verification complete.')
  ;(await root()).call('read_board', { since: startSeq - 2 })
  ;(await root()).call('stage_artifact', { path, title: 'HEAD v7' })
  const final = await root()
  assert(final.result.includes('"revision":' + (revision + 2)))
  await meta.getByText('@coordinator', { exact: true }).waitFor()
  await meta.getByText('r' + (revision + 2), { exact: true }).waitFor()
  await pip.getByTestId('swarm-stage-artifact-tab').filter({ hasText: 'HEAD v7' }).waitFor()
  await pip.getByText('Revised preview with corrected dimensions', { exact: true }).waitFor()
  assert.equal(await input.innerText(), newDraft)
  const pane = page.getByTestId('swarm-stage-pane')
  await page.getByTestId('swarm-stage-pip-dock').click()
  await page
    .getByTestId('swarm-stage-meta-bar')
    .getByText('@coordinator', { exact: true })
    .waitFor()
  await pane.getByText('Revised preview with corrected dimensions', { exact: true }).waitFor()
  assert.equal(await input.innerText(), newDraft)
  const cwd = join(dirname(workspace), '.dsh')
  const manifests = globSync('agy-swarm/*/stage.json', { cwd })
  assert.equal(manifests.length, 1)
  const manifest = join(cwd, manifests[0]!)
  const stage = z.object({
    stageVersion: z.number().int().nonnegative(),
    artifacts: z.array(z.object({ target: z.string() })),
  })
  const empty = page.getByTestId('swarm-stage-empty')
  const observe = async (label: string) => {
    const snapshot = stage.parse(JSON.parse(readFileSync(manifest, 'utf8')))
    const remaining = snapshot.artifacts.filter((item) => item.target === path).length
    const visible = await meta.isVisible()
    const cleared = await empty.isVisible()
    const version = snapshot.stageVersion
    console.log(
      'stage delete-and-close',
      label,
      'version',
      version,
      'remaining',
      remaining,
      'visible',
      visible,
      'empty',
      cleared,
    )
    return { version, remaining, visible, cleared }
  }
  const before = await observe('before')
  assert.equal(before.remaining, 1)
  rmSync(join(workspace, path))
  await empty.waitFor()
  const removed = await observe('ordinary')
  assert(removed.version > before.version && removed.remaining === 0 && !removed.visible)
  writeFileSync(join(workspace, path), 'Final preview')
  final.call('stage_artifact', { path, title: 'Final' })
  const published = await root()
  await meta.getByText('@coordinator', { exact: true }).waitFor()
  await pane.getByText('Final preview', { exact: true }).waitFor()
  const restored = await observe('republish')
  assert(restored.version > removed.version && restored.remaining === 1)
  rmSync(join(workspace, path))
  published.call('post_message', { text: '[done] Feedback verified.' })
  ;(await root()).say('The feedback check is complete.')
  await text('The feedback check is complete.').waitFor()
  await bar.waitFor({ state: 'hidden' })
  await empty.waitFor()
  const after = await observe('delete-and-close')
  assert(
    after.version > restored.version && after.remaining === 0 && !after.visible && after.cleared,
    'stale stage after delete-and-close',
  )
  model.idle()
  return {
    member: 'defaults',
    ...feedbackEvidence(workspace, { start: startSeq, f41: f41Seq, f42: f42Seq, f43: f43Seq }),
    readBack: [f41Seq, f42Seq],
    combined: [f41Seq, f42Seq],
    resumed: [f43Seq],
    stage: [
      { revision, title: 'HEAD v6', member: 'defaults' },
      { revision: revision + 1, title: 'HEAD v6', member: 'defaults', source: 'refresh' },
      { revision: revision + 2, title: 'HEAD v7', member: 'coordinator' },
      { revision: 1, title: 'Final', member: 'coordinator' },
    ],
    originalDraft: oldDraft,
    revisedDraft: newDraft,
    draftPreserved: true,
  }
}
