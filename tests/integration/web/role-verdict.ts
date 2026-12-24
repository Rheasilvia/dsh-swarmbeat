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

  const round2: Record<string, unknown> = {}
  report['round2'] = round2
  lead = await runTask('coordinator', lead, 'update', {
    task_id: 'task-rv',
    expected_revision: 3,
    title: 'B03 New acceptance terms',
    acceptance: 'r2 requires regression tests',
  })
  const b03AfterUpdate = JSON.parse(lead.result) as {
    task: {
      state: string
      accepted_submission_id: string | null
      assignment_version: number
      revision: number
      acceptance: string
    }
  }
  await card.locator('[data-state="in_progress"]').first().waitFor()
  const expandB03 = card.locator('button[aria-expanded="false"]').first()
  if (await expandB03.isVisible()) await expandB03.click()
  await card.getByText('B03 New acceptance terms', { exact: true }).waitFor()
  const b03CardText = await card.innerText()
  await page.screenshot({
    path: join(output, 'criteria.png'),
    animations: 'disabled',
    mask: [page.getByText(/token=|\/Users\/|\/tmp\/|\/home\//)],
  })
  const b03ReopenedOk =
    b03AfterUpdate.task.state === 'in_progress' &&
    b03AfterUpdate.task.accepted_submission_id === null &&
    b03AfterUpdate.task.assignment_version === 2 &&
    b03AfterUpdate.task.acceptance === 'r2 requires regression tests' &&
    !b03CardText.includes('100%') &&
    !b03CardText.includes(subId)
  assert(b03ReopenedOk, 'B03 failed: approved task stayed done or kept old approval badge')

  author = await runTask('defaults', author, 'submit', {
    task_id: 'task-rv',
    expected_revision: b03AfterUpdate.task.revision,
    summary: 'Resubmit for r2',
    evidence: [{ artifact_id: artId, revision: rev }],
  })
  const subId2 = (JSON.parse(author.result) as { submission: { id: string } }).submission.id
  reviewer = await runTask('api-reviewer', reviewer, 'get', { task_id: 'task-rv' })
  const r2Rev = (JSON.parse(reviewer.result) as { task: { revision: number } }).task.revision
  reviewer = await runTask(
    'api-reviewer',
    reviewer,
    'verdict',
    {
      task_id: 'task-rv',
      expected_revision: r2Rev,
      assignment_version: 2,
      reason: 'r2 verified',
      request_id: 'rv-b03-reapprove',
    },
    { submission_id: subId2, decision: 'accepted' },
  )
  const b03Reapproved = JSON.parse(reviewer.result) as {
    task: { state: string; accepted_submission_id: string | null; revision: number }
  }
  await card.getByText('100%', { exact: true }).waitFor()
  const b03List = await runTask('api-reviewer', reviewer, 'list', {})
  reviewer = b03List
  const b03Verdicts = (JSON.parse(b03List.result) as { verdicts: unknown[] }).verdicts
  assert.equal(b03Reapproved.task.state, 'done')
  assert.equal(b03Reapproved.task.accepted_submission_id, subId2)
  assert.equal(b03Verdicts.length, 2)
  round2['b03'] = {
    stateAfterCriteriaChange: b03AfterUpdate.task.state,
    taskRevision: b03AfterUpdate.task.revision,
    acceptedSubmissionIdAfterChange: b03AfterUpdate.task.accepted_submission_id,
    acceptedPointerCleared: b03AfterUpdate.task.accepted_submission_id === null,
    assignmentVersion: b03AfterUpdate.task.assignment_version,
    acceptanceAfterChange: b03AfterUpdate.task.acceptance,
    requirementsUpdated: b03AfterUpdate.task.acceptance === 'r2 requires regression tests',
    uiHundredHiddenAfterChange: !b03CardText.includes('100%'),
    oldApprovalHiddenAfterChange: !b03CardText.includes(subId),
    resubmittedId: subId2,
    reapprovedState: b03Reapproved.task.state,
    reapprovedAcceptedId: b03Reapproved.task.accepted_submission_id,
    reapprovedUiHundred: true,
    totalVerdicts: b03Verdicts.length,
  }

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
  assert(invalidatedRev >= b03Reapproved.task.revision + 1)
  reviewer.call('swarm', {
    action: 'task',
    task_op: 'verdict',
    submission_id: subId2,
    decision: 'accepted',
    payload: JSON.stringify({
      task_id: 'task-rv',
      expected_revision: invalidatedRev,
      assignment_version: 2,
      reason: 'stale approval',
      request_id: 'rv-stale',
    }),
  })
  reviewer = await provider.next('api-reviewer', true)
  evidence['staleArtifactRejected'] = reviewer.isError

  lead = await runTask('coordinator', lead, 'create', {
    id: 'task-phantom',
    thread_id: 'th-rv',
    title: 'B07 Missing post',
    owner: 'defaults',
    reviewer_id: 'api-reviewer',
    acceptance: 'provide a valid board post',
    review_policy: 'independent',
  })
  author.call('swarm', {
    action: 'task',
    task_op: 'submit',
    payload: JSON.stringify({
      task_id: 'task-phantom',
      expected_revision: 1,
      seq: 12345,
      evidence: [{ seq: 12345 }],
    }),
  })
  author = await provider.next('defaults', true)
  const missingPostError = author.result.slice(0, 200)
  assert.match(author.result, /12345|does not exist/i)
  const afterPhantom = await runTask('api-reviewer', reviewer, 'list', {})
  reviewer = afterPhantom
  const phantomVerdicts = (
    JSON.parse(afterPhantom.result) as { verdicts: Array<{ task_id: string }> }
  ).verdicts.filter((v) => v.task_id === 'task-phantom')
  assert.equal(phantomVerdicts.length, 0)

  author = await runTask('defaults', author, 'submit', {
    task_id: 'task-phantom',
    expected_revision: 1,
    seq: 1,
    evidence: [{ seq: 1 }],
  })
  const validPostSubId = (JSON.parse(author.result) as { submission: { id: string } }).submission.id
  reviewer = await runTask(
    'api-reviewer',
    reviewer,
    'verdict',
    {
      task_id: 'task-phantom',
      expected_revision: 2,
      assignment_version: 1,
      reason: 'verified real post #1',
      request_id: 'rv-b07-valid',
    },
    { submission_id: validPostSubId, decision: 'accepted' },
  )
  const validPostOutcome = JSON.parse(reviewer.result) as { task: { state: string } }
  assert.equal(validPostOutcome.task.state, 'done')
  round2['b07'] = {
    missingPostRejected: true,
    missingPostError,
    verdictsWrittenForMissingPost: phantomVerdicts.length,
    approvedWithoutPost: false,
    validPostSubId,
    validPostApproved: validPostOutcome.task.state === 'done',
  }

  const round3: Record<string, unknown> = {}
  report['round3'] = round3

  lead = await runTask('coordinator', lead, 'create', {
    id: 'task-r3-ev',
    thread_id: 'th-rv',
    title: 'R3 Evidence enforcement',
    owner: 'defaults',
    reviewer_id: 'api-reviewer',
    acceptance: 'must cite verifiable evidence',
    review_policy: 'independent',
  })
  author.call('swarm', {
    action: 'task',
    task_op: 'submit',
    payload: JSON.stringify({
      task_id: 'task-r3-ev',
      expected_revision: 1,
      evidence: [{}],
    }),
  })
  author = await provider.next('defaults', true)
  const c02EmptySubmitError = author.result.slice(0, 200)
  assert.match(author.result, /evidence|empty|verifiable|artifact|seq/i)

  author.call('swarm', {
    action: 'task',
    task_op: 'submit',
    payload: JSON.stringify({
      task_id: 'task-r3-ev',
      expected_revision: 1,
      evidence: [{ label: 'label only' }],
    }),
  })
  author = await provider.next('defaults', true)
  const c02LabelSubmitError = author.result.slice(0, 200)
  assert.match(author.result, /evidence|verifiable|artifact|seq/i)

  author = await runTask('defaults', author, 'submit', {
    task_id: 'task-r3-ev',
    expected_revision: 1,
    summary: 'no evidence yet',
  })
  const r3NoEvSubId = (JSON.parse(author.result) as { submission: { id: string } }).submission.id

  reviewer.call('swarm', {
    action: 'task',
    task_op: 'verdict',
    submission_id: r3NoEvSubId,
    decision: 'accepted',
    payload: JSON.stringify({
      task_id: 'task-r3-ev',
      expected_revision: 2,
      assignment_version: 1,
      reason: 'approve without evidence',
      request_id: 'rv-r3-c01',
    }),
  })
  reviewer = await provider.next('api-reviewer', true)
  const c01Error = reviewer.result.slice(0, 200)
  assert.match(reviewer.result, /evidence/i)

  reviewer.call('swarm', {
    action: 'task',
    task_op: 'verdict',
    submission_id: r3NoEvSubId,
    decision: 'accepted',
    payload: JSON.stringify({
      task_id: 'task-r3-ev',
      expected_revision: 2,
      assignment_version: 1,
      reason: 'approve with empty object',
      evidence: [{}],
      request_id: 'rv-r3-c02',
    }),
  })
  reviewer = await provider.next('api-reviewer', true)
  const c02VerdictError = reviewer.result.slice(0, 200)
  assert.match(reviewer.result, /evidence/i)

  const afterR3Ev = await runTask('api-reviewer', reviewer, 'list', {})
  reviewer = afterR3Ev
  const r3EvState = JSON.parse(afterR3Ev.result) as {
    tasks: Array<{ id: string; state: string; accepted_submission_id: string | null }>
    verdicts: Array<{ task_id: string }>
  }
  const r3EvTask = r3EvState.tasks.find((t) => t.id === 'task-r3-ev')
  const r3EvVerdicts = r3EvState.verdicts.filter((v) => v.task_id === 'task-r3-ev')
  assert.equal(r3EvTask?.state, 'review')
  assert.equal(r3EvTask?.accepted_submission_id, null)
  assert.equal(r3EvVerdicts.length, 0)
  round3['c01'] = {
    noEvidenceRejected: true,
    error: c01Error,
    stateAfter: r3EvTask?.state,
    verdictsWritten: r3EvVerdicts.length,
  }
  round3['c02'] = {
    emptyObjectSubmitRejected: true,
    emptySubmitError: c02EmptySubmitError,
    labelOnlySubmitRejected: true,
    labelSubmitError: c02LabelSubmitError,
    emptyObjectVerdictRejected: true,
    emptyVerdictError: c02VerdictError,
    verdictsWritten: r3EvVerdicts.length,
  }

  author.call('swarm', {
    action: 'task',
    task_op: 'submit',
    payload: JSON.stringify({
      task_id: 'task-phantom',
      expected_revision: 3,
      seq: 1,
      evidence: [{ seq: 1 }],
    }),
  })
  author = await provider.next('defaults', true)
  const c05Error = author.result.slice(0, 200)
  assert.match(author.result, /done|reopen/i)

  const afterC05Reject = await runTask('api-reviewer', reviewer, 'get', {
    task_id: 'task-phantom',
  })
  reviewer = afterC05Reject
  const phantomStillDone = JSON.parse(afterC05Reject.result) as {
    task: { state: string; accepted_submission_id: string | null; revision: number }
  }
  assert.equal(phantomStillDone.task.state, 'done')
  assert.equal(phantomStillDone.task.accepted_submission_id, validPostSubId)

  lead = await runTask('coordinator', lead, 'update', {
    task_id: 'task-phantom',
    expected_revision: phantomStillDone.task.revision,
    state: 'in_progress',
  })
  const phantomReopened = JSON.parse(lead.result) as {
    task: {
      state: string
      accepted_submission_id: string | null
      revision: number
      assignment_version: number
    }
  }
  assert.equal(phantomReopened.task.state, 'in_progress')
  assert.equal(phantomReopened.task.accepted_submission_id, null)

  author = await runTask('defaults', author, 'submit', {
    task_id: 'task-phantom',
    expected_revision: phantomReopened.task.revision,
    seq: 1,
    evidence: [{ seq: 1 }],
  })
  const c05ReopenedSubId = (JSON.parse(author.result) as { submission: { id: string } }).submission
    .id
  reviewer = await runTask(
    'api-reviewer',
    reviewer,
    'verdict',
    {
      task_id: 'task-phantom',
      expected_revision: phantomReopened.task.revision + 1,
      assignment_version: phantomReopened.task.assignment_version,
      reason: 'verified after coordinator reopen',
      request_id: 'rv-r3-c05',
    },
    { submission_id: c05ReopenedSubId, decision: 'accepted' },
  )
  const c05Final = JSON.parse(reviewer.result) as {
    task: { state: string; accepted_submission_id: string | null }
  }
  assert.equal(c05Final.task.state, 'done')
  assert.equal(c05Final.task.accepted_submission_id, c05ReopenedSubId)
  round3['c05'] = {
    workerSubmitOnDoneRejected: true,
    error: c05Error,
    stateRemainedDone: phantomStillDone.task.state === 'done',
    acceptedSubmissionPreserved: phantomStillDone.task.accepted_submission_id === validPostSubId,
    coordinatorReopenedState: phantomReopened.task.state,
    resubmittedId: c05ReopenedSubId,
    reapprovedState: c05Final.task.state,
    reapprovedAcceptedId: c05Final.task.accepted_submission_id,
  }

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
