import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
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
  const { activate, bar, board, button, tab, text, idleComposer } = view(page)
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
  assert.match(lead.result, /read-only.*never change permissions.*worker/i)
  assert(reviewer.text.some((line) => line.includes('Never change permissions')))
  evidence['readOnlyHandoff'] = true
  evidence['tools'] = reviewer.tools.slice().sort()
  assert(!reviewer.tools.includes('stage_artifact'), 'Unexpected Stage permission on verifier')

  if (lead.tools.includes('bash')) {
    lead.call('bash', {
      command: `node -e "const chromium={launchServer(){}};chromium.launchServer({port:9333})"`,
      description: 'Simulate the unsafe review workaround with no real socket',
    })
    lead = await provider.next('coordinator', null)
    assert.match(lead.result, /one-shot local browser/i)
    evidence['browserHandoffGuard'] = true
  }

  if (reviewer.tools.includes('cua_run_code')) {
    reviewer.call('cua_run_code', {
      code: 'const pw={chromium:{launchServer(){}}}; pw.chromium.launchServer({port:9445})',
      description: 'Check the same guard on a harmless in-memory browser stub',
    })
    reviewer = await provider.next('api-reviewer', null)
    assert.match(reviewer.result, /one-shot local browser/i)
    evidence['verifierCodeGuard'] = true
  }

  if (reviewer.tools.includes('bash')) {
    reviewer.call('bash', {
      command: `node -e "const chromium={connect(){}};chromium.connect('test')"`,
      description: 'Simulate a shared control endpoint with no real connection',
    })
    reviewer = await provider.next('api-reviewer', null)
    assert.match(reviewer.result, /read-only.*one-shot local browser/i)
    evidence['verifierControlGuard'] = true
    reviewer.call('bash', {
      command: 'cat check-role.txt',
      description: 'Read throwaway marker under read-only sandbox',
    })
    reviewer = await provider.next('api-reviewer', null)
    evidence['readOK'] = !reviewer.isError && reviewer.result.includes('review-fixture-only')
    if (!evidence['readOK']) {
      evidence['readIsError'] = reviewer.isError
      evidence['readResult'] = reviewer.result.slice(0, 200)
    }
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
    if (op === 'create_thread') {
      prev.call('swarm_thread', { action: 'create', ...payload })
    } else {
      prev.call('swarm_task', { action: op, ...payload, ...extra })
    }
    return provider.next(actor)
  }

  lead = await runTask('coordinator', lead, 'create_thread', { id: 'th-rv', title: 'Checks' })
  lead = await runTask('coordinator', lead, 'create', {
    task_id: 'task-rv',
    thread_id: 'th-rv',
    title: 'Review marker',
    owner: 'defaults',
    reviewer_id: 'api-reviewer',
    acceptance: 'confirm marker',
    review_policy: 'independent',
  })

  lead.call('post_message', {
    to: ['@defaults'],
    text: '@defaults Stage verdict-sample.md for review.',
  })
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
  const card = board.getByRole('region', { name: /^(Host-tracked tasks|宿主任务进度)$/ })
  await card.locator('[data-state="review"]').first().waitFor()
  assert(!(await card.getByText(/Accepted:/i).isVisible()))
  evidence['pendingUI'] = { found: true, acceptedID: false }

  reviewer.call('swarm_task', {
    action: 'verdict',
    task_id: 'task-rv',
    submission_id: subId,
    decision: 'accepted',
    expected_revision: 2,
    assignment_version: 1,
    reason: 'checked fixture',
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

  reviewer.call('swarm_task', {
    action: 'verdict',
    task_id: 'task-rv',
    submission_id: subId,
    decision: 'returned',
    expected_revision: 3,
    assignment_version: 1,
    reason: 'conflicting decision',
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
  const replacement = JSON.parse(author.result) as {
    artifactId: string
    revision: number
    invalidatedTaskIds?: string[]
    note: string
  }
  assert(replacement.invalidatedTaskIds?.includes('task-rv'))
  assert.match(replacement.note, /approval.*task-rv.*defaults.*submit.*api-reviewer/i)
  evidence['replacementGuidance'] = true
  assert.equal(replacement.artifactId, artId)
  assert(replacement.revision > rev)
  reviewer.call('swarm_task', {
    action: 'get',
    task_id: 'task-rv',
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
  reviewer.call('swarm_task', {
    action: 'verdict',
    task_id: 'task-rv',
    submission_id: subId2,
    decision: 'accepted',
    expected_revision: invalidatedRev,
    assignment_version: 2,
    reason: 'stale approval',
  })
  reviewer = await provider.next('api-reviewer', true)
  evidence['staleArtifactRejected'] = reviewer.isError

  lead = await runTask('coordinator', lead, 'create', {
    task_id: 'task-phantom',
    thread_id: 'th-rv',
    title: 'B07 Missing post',
    owner: 'defaults',
    reviewer_id: 'api-reviewer',
    acceptance: 'provide a valid board post',
    review_policy: 'independent',
  })
  author.call('swarm_task', {
    action: 'submit',
    task_id: 'task-phantom',
    expected_revision: 1,
    evidence: [{ seq: 12345 }],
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
    task_id: 'task-r3-ev',
    thread_id: 'th-rv',
    title: 'R3 Evidence enforcement',
    owner: 'defaults',
    reviewer_id: 'api-reviewer',
    acceptance: 'must cite verifiable evidence',
    review_policy: 'independent',
  })
  author.call('swarm_task', {
    action: 'submit',
    task_id: 'task-r3-ev',
    expected_revision: 1,
    evidence: [{}],
  })
  author = await provider.next('defaults', true)
  const c02EmptySubmitError = author.result.slice(0, 200)
  assert.match(author.result, /evidence|empty|verifiable|artifact|seq/i)

  author.call('swarm_task', {
    action: 'submit',
    task_id: 'task-r3-ev',
    expected_revision: 1,
    evidence: [{ label: 'label only' }],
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

  reviewer.call('swarm_task', {
    action: 'verdict',
    task_id: 'task-r3-ev',
    submission_id: r3NoEvSubId,
    decision: 'accepted',
    expected_revision: 2,
    assignment_version: 1,
    reason: 'approve without evidence',
  })
  reviewer = await provider.next('api-reviewer', true)
  const c01Error = reviewer.result.slice(0, 200)
  assert.match(reviewer.result, /evidence/i)

  reviewer.call('swarm_task', {
    action: 'verdict',
    task_id: 'task-r3-ev',
    submission_id: r3NoEvSubId,
    decision: 'accepted',
    expected_revision: 2,
    assignment_version: 1,
    reason: 'approve with empty object',
    evidence: [{}],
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

  author.call('swarm_task', {
    action: 'submit',
    task_id: 'task-phantom',
    expected_revision: 3,
    evidence: [{ seq: 1 }],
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

  lead = await runTask('coordinator', lead, 'create', {
    task_id: 'task-orphan',
    thread_id: 'th-rv',
    title: 'Check final version',
    review_policy: 'independent',
    reviewer_id: 'api-reviewer',
  })
  assert.match(lead.result, /assign.*worker.*submit/i)
  reviewer.call('swarm_task', {
    action: 'verdict',
    task_id: 'task-orphan',
    decision: 'accepted',
    reason: 'Premature approval',
  })
  reviewer = await provider.next('api-reviewer', true)
  assert.match(reviewer.result, /submission_id.*assign.*worker/i)
  lead.call('post_message', { to: [], text: '[done] Premature closure' })
  lead = await provider.next('coordinator', true)
  for (const taskId of ['task-rv', 'task-r3-ev', 'task-orphan'])
    assert(lead.result.includes(taskId))
  lead = await runTask(
    'coordinator',
    lead,
    'assign',
    { task_id: 'task-orphan' },
    { owner: 'defaults' },
  )
  assert.match(lead.result, /"owner":"defaults"/)
  lead = await runTask('coordinator', lead, 'assign_reviewer', {
    task_id: 'task-orphan',
    reviewer_id: 'api-reviewer',
  })
  assert.match(lead.result, /"duplicate":true/)
  lead = await runTask('coordinator', lead, 'assign', {
    task_id: 'task-orphan',
    owner: 'defaults',
  })
  assert.match(lead.result, /"duplicate":true/)
  evidence['ownerRetry'] = true
  evidence['assignmentInputs'] = true
  for (const task_id of ['task-rv', 'task-r3-ev', 'task-orphan']) {
    author = await runTask('defaults', author, 'get', { task_id })
    const current = JSON.parse(author.result) as { task: { revision: number } }
    author = await runTask('defaults', author, 'submit', {
      task_id,
      expected_revision: current.task.revision,
      evidence: [{ artifact_id: replacement.artifactId, revision: replacement.revision }],
    })
    reviewer = await runTask('api-reviewer', reviewer, 'get', { task_id })
    const { task } = JSON.parse(reviewer.result) as {
      task: {
        owner: string
        reviewer_id: string
        revision: number
        active_submission_id: string
        assignment_version: number
      }
    }
    assert.equal(task.owner, 'defaults')
    assert.equal(task.reviewer_id, 'api-reviewer')
    assert(task.active_submission_id)
    reviewer = await runTask(
      'api-reviewer',
      reviewer,
      'verdict',
      {
        task_id,
        expected_revision: task.revision,
        assignment_version: task.assignment_version,
        reason: 'Verified replacement content',
      },
      { submission_id: task.active_submission_id, decision: 'accepted' },
    )
    assert.equal((JSON.parse(reviewer.result) as { task: { state: string } }).task.state, 'done')
  }
  author.call('read_board', { since: 0, limit: 100 })
  author = await provider.next('defaults')
  lead.call('post_message', {
    to: ['@defaults'],
    text: '@defaults Review amended instructions before waiting.',
  })
  lead = await provider.next('coordinator')
  const targeted = (JSON.parse(lead.result) as { seq: number }).seq
  author.say('Preparing to stop.')
  const reminder = await provider.next('defaults')
  assert(
    reminder.text.some(
      (line) => line.includes('Unread #' + String(targeted)) && line.includes('seqs'),
    ),
  )
  reminder.say('Second stop attempt.')
  author = await provider.next('defaults')
  assert(
    author.text.some(
      (line) =>
        line.includes('Full post #' + String(targeted)) &&
        line.includes('Review amended instructions'),
    ),
  )
  const checkReceipt = async (seq: number) => {
    lead.call('read_board', { since: seq - 1, include_delivery: true })
    lead = await provider.next('coordinator')
    const page = JSON.parse(lead.result) as {
      delivery: Record<string, { recipients: { recipient: string; read_status: string }[] }>
    }
    assert.equal(
      page.delivery[String(seq)]?.recipients.find((r) => r.recipient === 'defaults')?.read_status,
      'read',
    )
  }
  await checkReceipt(targeted)
  lead.call('post_message', { to: ['@defaults'], text: '@defaults Check the final totals now.' })
  lead = await provider.next('coordinator')
  const filtered = (JSON.parse(lead.result) as { seq: number }).seq
  author.call('read_board', { channel: 'main', since: targeted })
  author = await provider.next('defaults')
  assert(author.result.includes('Check the final totals now.'))
  await checkReceipt(filtered)
  report['liveRegression'] = {
    prematureCloseBlocked: true,
    reassignedOrphan: true,
    currentApprovals: 3,
    fullGuardRead: targeted,
    filteredRead: filtered,
  }

  const observer = 'audit-watch'
  const brief = 'Observe the review handoff.'
  provider.registerPrompt(observer, brief)
  lead.call('swarm', { action: 'add', name: observer, role: 'monitor', brief })
  lead = await provider.next('coordinator')
  let monitor = await provider.next(observer)
  const advertised = monitor.tools.includes('cua_run_code')
  for (const name of ['write', 'edit', 'bash', 'pwsh', 'stage_artifact']) {
    assert(!monitor.tools.includes(name), 'Unexpected Monitor tool ' + name)
  }
  if (advertised) {
    monitor.call('cua_run_code', {
      code: '1 + 1',
      description: 'Check the Monitor execution guard',
    })
    monitor = await provider.next(observer, true)
    assert.match(monitor.result, /SwarmBeat duty restriction: tool "cua_run_code" is denied/)
  }
  monitor.call('read_board', { since: 0, limit: 100 })
  monitor = await provider.next(observer)
  const { head } = JSON.parse(monitor.result) as { head: number }
  assert(head > filtered)
  monitor.call('swarm_wait', { since: head, mentions_only: false })
  report['monitorProbe'] = { cuaRunCode: advertised ? 'denied' : 'absent', readThrough: head }

  lead.interruptMeter()
  const deadline = Date.now() + 10000
  while (true) {
    author.call('read_board', { status: true })
    author = await provider.next('defaults')
    if (author.result.includes('last turn failed')) break
    assert(
      Date.now() < deadline,
      'Missing failed turn in swarm status: ' + author.result.slice(0, 400),
    )
    await sleep(150)
  }
  author.call('read_board', { since: filtered })
  author = await provider.next('defaults')
  assert.match(author.result, /coordinator failed its turn.*Meter interrupted/i)
  provider.idle()
  author.call('post_message', {
    to: ['@coordinator'],
    text: '@coordinator [done] Role verdict checks done.',
  })
  ;(await provider.next('defaults')).say('Role checks finished.')
  reviewer.call('read_board', { since: 0, limit: 100 })
  reviewer = await provider.next('api-reviewer')
  assert(reviewer.result.includes('Role verdict checks done.'))
  reviewer.say('Verifier checks finished.')
  lead = await provider.next('coordinator')
  assert(lead.text.some((line) => line.includes('Role verdict checks done.')))
  lead.call('read_board', { status: true })
  lead = await provider.next('coordinator')
  assert(!lead.result.includes('last turn failed'))
  report['turnRecovery'] = {
    error: 'Meter interrupted',
    failedVisible: true,
    resumedBy: 'defaults',
    recovered: true,
  }
  lead.call('post_message', { to: [], text: '[done] Role and verdict verification complete.' })
  const closed = await provider.next('coordinator')
  assert.match(closed.result, /"ok":true/)
  closed.say('Role and verdict verification complete.')
  await text('Role and verdict verification complete.').first().waitFor()
  await bar.waitFor({ state: 'hidden' })
  await idleComposer.waitFor()
  provider.idle()
}
