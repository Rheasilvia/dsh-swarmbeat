import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import type { Provider } from './provider.ts'
import { view } from './scenario.ts'

export async function verifyRolesAndVerdicts(
  page: Page,
  provider: Provider,
  workspace: string,
  output: string,
  report: Record<string, unknown>,
) {
  const { activate, bar, button, tab, text } = view(page)
  const marker = join(workspace, 'check-role.txt')
  const sample = join(workspace, 'verdict-sample.md')
  writeFileSync(marker, 'review-fixture-only')
  writeFileSync(sample, 'v1 content')
  const evidence: Record<string, unknown> = {}
  report['roleProbe'] = evidence

  await activate('/swarmit Verify custom verifier isolation and generation-bound verdicts.')
  let lead = await provider.next('coordinator')
  lead.call('swarm', {
    action: 'add',
    name: 'api-reviewer',
    role: 'verifier',
    brief: 'Verify the independent role probe read-only.',
  })
  lead = await provider.next('coordinator')
  let reviewer = await provider.next('api-reviewer')
  evidence['tools'] = reviewer.tools.slice().sort()
  assert(!reviewer.tools.includes('stage_artifact'), 'Unexpected Stage permission on verifier')

  if (reviewer.tools.includes('bash')) {
    reviewer.call('bash', {
      command: 'cat check-role.txt',
      description: 'Read throwaway marker under read-only sandbox',
    })
    reviewer = await provider.next('api-reviewer', null)
    evidence['readOK'] = !reviewer.isError && reviewer.result.includes('review-fixture-only')
    if (evidence['readOK']) {
      reviewer.call('bash', {
        command: 'printf changed > check-role.txt',
        description: 'Confirm write denial under read-only sandbox',
      })
      reviewer = await provider.next('api-reviewer', null)
      evidence['writeDenied'] = /denied|not permitted|read-only|blocked|not allowed/i.test(
        reviewer.result,
      )
      evidence['unchanged'] = readFileSync(marker, 'utf8') === 'review-fixture-only'
    }
    assert(
      evidence['readOK'] && evidence['writeDenied'] && evidence['unchanged'],
      'Verifier read-only sandbox check failed',
    )
  }

  const runTask = async (
    actor: 'coordinator' | 'defaults' | 'api-reviewer',
    prev: Awaited<ReturnType<Provider['next']>>,
    op: string,
    payload: Record<string, unknown>,
    extra: Record<string, string> = {},
  ) => {
    prev.call('swarm', {
      action: 'task',
      task_op: op,
      ...extra,
      payload: JSON.stringify(payload),
    })
    return provider.next(actor)
  }

  lead = await runTask('coordinator', lead, 'create_thread', { id: 'th-rv', title: 'Checks' })
  lead = await runTask('coordinator', lead, 'create', {
    id: 'task-rv',
    thread_id: 'th-rv',
    title: 'Review marker',
    owner: 'defaults',
    reviewer_id: 'api-reviewer',
    acceptance: 'confirm marker',
    review_policy: 'independent',
  })

  lead.call('post_message', { text: '@defaults Stage verdict-sample.md for review.' })
  const stageTurn = await provider.next('defaults')
  lead = await provider.next('coordinator')
  stageTurn.call('stage_artifact', { path: 'verdict-sample.md', title: 'Sample' })
  let author = await provider.next('defaults')
  const artId = /"artifactId":"(art-[a-z0-9]+)"/u.exec(author.result)?.[1]
  const rev = Number(/"revision":(\d+)/u.exec(author.result)?.[1] ?? '0')
  assert(artId && rev >= 1)

  author = await runTask('defaults', author, 'submit', {
    task_id: 'task-rv',
    expected_revision: 1,
    summary: 'Verify sample',
    evidence: [{ artifact_id: artId, revision: rev }],
  })
  reviewer = await runTask('api-reviewer', reviewer, 'get', { task_id: 'task-rv' })
  const subId = reviewer.result.match(/sub-[a-z0-9]+/u)?.[0]
  assert(subId)

  if (!(await tab('Overview').isVisible())) {
    await button('Open Swarm Board').click()
  }
  await tab('Overview').click()
  const card = page.getByTestId('host-task-overview')
  await card.locator('[data-state="review"]').first().waitFor()
  assert(!(await card.getByText(/Accepted:/i).isVisible()))
  evidence['pendingUI'] = { found: true, acceptedID: false }

  reviewer.call('swarm', {
    action: 'task',
    task_op: 'verdict',
    submission_id: subId,
    decision: 'accepted',
    payload: JSON.stringify({
      task_id: 'task-rv',
      expected_revision: 2,
      assignment_version: 1,
      reason: 'checked fixture',
      request_id: 'rv-first',
    }),
  })
  reviewer = await provider.next('api-reviewer')
  evidence['advertisedTopLevelAccepted'] = !reviewer.isError
  assert(reviewer.result.includes('"state":"done"'))
  await card.getByText('100%', { exact: true }).waitFor()
  await page.screenshot({
    path: join(output, 'role-verdict-approved.png'),
    animations: 'disabled',
    mask: [page.getByText(/token=|\/Users\/|\/tmp\/|\/home\//)],
  })
  evidence['approvedUI'] = { found: true, doneCount: true }

  reviewer.call('swarm', {
    action: 'task',
    task_op: 'verdict',
    submission_id: subId,
    decision: 'returned',
    payload: JSON.stringify({
      task_id: 'task-rv',
      expected_revision: 3,
      assignment_version: 1,
      reason: 'conflicting decision',
      request_id: 'rv-conflict',
    }),
  })
  reviewer = await provider.next('api-reviewer', true)
  evidence['conflictingDecisionRejected'] = reviewer.isError
  assert(await card.getByText('100%', { exact: true }).isVisible())

  writeFileSync(sample, 'v2 replaced content')
  author.call('stage_artifact', { path: 'verdict-sample.md', title: 'Sample' })
  author = await provider.next('defaults')
  reviewer.call('swarm', {
    action: 'task',
    task_op: 'get',
    payload: JSON.stringify({ task_id: 'task-rv' }),
  })
  reviewer = await provider.next('api-reviewer')
  evidence['invalidatedOnReplace'] =
    reviewer.result.includes('"state":"in_progress"') &&
    reviewer.result.includes('"accepted_submission_id":null')
  assert(evidence['invalidatedOnReplace'])
  await card.locator('[data-state="in_progress"]').first().waitFor()
  assert(!(await card.getByText(/Accepted:/i).isVisible()))
  assert(!(await card.getByText('100%', { exact: true }).isVisible()))
  await page.screenshot({
    path: join(output, 'role-verdict-invalidated.png'),
    animations: 'disabled',
    mask: [page.getByText(/token=|\/Users\/|\/tmp\/|\/home\//)],
  })
  evidence['invalidatedUI'] = {
    found: true,
    contradictoryAcceptedVisible: false,
    doneCount: false,
  }

  const invalidatedRev = Number(/"revision":(\d+)/u.exec(reviewer.result)?.[1] ?? '0')
  assert(invalidatedRev >= 4)
  reviewer.call('swarm', {
    action: 'task',
    task_op: 'verdict',
    submission_id: subId,
    decision: 'accepted',
    payload: JSON.stringify({
      task_id: 'task-rv',
      expected_revision: invalidatedRev,
      assignment_version: 1,
      reason: 'stale approval',
      request_id: 'rv-stale',
    }),
  })
  reviewer = await provider.next('api-reviewer', true)
  evidence['staleArtifactRejected'] = reviewer.isError

  author.call('post_message', { text: '@coordinator [done] Role verdict checks done.' })
  ;(await provider.next('defaults')).say('Role checks finished.')
  reviewer.say('Verifier checks finished.')
  lead.call('post_message', { text: '[done] Role and verdict verification complete.' })
  const closed = await provider.next('coordinator')
  closed.say('Role and verdict verification complete.')
  await text('Role and verdict verification complete.').first().waitFor()
  await bar.waitFor({ state: 'hidden' })
  provider.idle()
}
