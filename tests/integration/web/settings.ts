import assert from 'node:assert/strict'
import { existsSync, globSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { zstdDecompressSync } from 'node:zlib'
import type { Browser, Page } from 'playwright-core'
import { z } from 'zod'
import { SwarmModelsApiResponseSchema } from '@shared'
import type { Provider } from './provider.ts'
import { handlePreviewNotice, view } from './scenario.ts'

const PROVIDER_ID = 'deepseek-official'
const MODEL_A = 'deepseek-flash'
const MODEL_B = 'deepseek-v4-pro'
const KEY_B = JSON.stringify([PROVIDER_ID, MODEL_B])

interface RequestHeaderConfig {
  readonly provider?: string | undefined
  readonly model?: string | undefined
  readonly reasoningEffort?: string | undefined
}

const headerLineSchema = z.looseObject({
  isSeeded: z.boolean().optional(),
  inheritedEventCount: z.number().optional(),
})

const eventLineSchema = z.looseObject({
  type: z.string(),
  seq: z.number(),
  data: z
    .looseObject({
      header: z
        .looseObject({
          config: z
            .object({
              provider: z.string().optional(),
              model: z.string().optional(),
              reasoningEffort: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
})

const addResultSchema = z.object({
  ok: z.literal(true),
  members: z.array(
    z.object({
      name: z.string(),
      conversation_id: z.string(),
      brief_seq: z.number(),
    }),
  ),
})

function listBoardDirs(dshHome: string): readonly string[] {
  const dir = join(dshHome, 'agy-swarm')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
}

function readPatchText(dshHome: string): string {
  const patchPath = join(dshHome, 'profiles', 'web', 'cordis.patch.yml')
  return existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
}

function findSessionLogFiles(dshHome: string, sessionId: string): readonly string[] {
  const sessionsRoot = join(dshHome, 'sessions')
  if (!existsSync(sessionsRoot)) return []
  const candidates = globSync(`**/*${sessionId}*/session*.jsonl*`, { cwd: sessionsRoot })
  return candidates.map((rel) => join(sessionsRoot, rel)).sort()
}

async function readFirstNonInheritedRequestConfig(
  dshHome: string,
  sessionId: string,
): Promise<RequestHeaderConfig> {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const files = findSessionLogFiles(dshHome, sessionId)
    for (const file of files) {
      const raw = readFileSync(file)
      const text = file.endsWith('.zstd')
        ? zstdDecompressSync(raw).toString('utf8')
        : raw.toString('utf8')
      const lines = text.split('\n').filter((line) => line.trim().length > 0)
      if (lines.length < 2) continue
      const header = headerLineSchema.safeParse(JSON.parse(lines[0]!))
      const isSeeded = header.success && header.data.isSeeded === true
      const explicitCut = header.success ? header.data.inheritedEventCount : undefined
      const events = lines
        .slice(1)
        .map((line) => eventLineSchema.safeParse(JSON.parse(line)))
        .filter((res) => res.success)
        .map((res) => res.data)
      let startSeq = explicitCut ?? 0
      if (isSeeded && explicitCut === undefined) {
        const modelSelection = events.findLast((ev) => ev.type === 'model/selection')
        if (modelSelection) {
          startSeq = modelSelection.seq + 1
        } else {
          const firstTurnEnd = events.find((ev) => ev.type === 'turn/end')
          startSeq = firstTurnEnd ? firstTurnEnd.seq + 1 : Number.MAX_SAFE_INTEGER
        }
      }
      for (const ev of events) {
        if (ev.seq < startSeq) continue
        if (ev.type === 'request/header' && ev.data?.header?.config) {
          return ev.data.header.config
        }
      }
    }
    await sleep(100)
  }
  throw new Error(`Missing non-inherited request/header.config for session ${sessionId}`)
}

async function openSettingsPopover(page: Page) {
  const { activate } = view(page)
  await activate('/swarmit settings')
  const dialog = page.getByRole('dialog', { name: 'SwarmBeat Settings' })
  await dialog.waitFor()
  return dialog
}

export async function verifyBlankSettings(
  page: Page,
  dshHome: string,
  output: string,
  evidence: Record<string, unknown>,
) {
  assert.deepEqual(listBoardDirs(dshHome), [], 'Expected zero boards before blank settings test')
  const catalogPromise = page.waitForResponse(
    (res) => res.url().includes('/api/agy-swarm/models') && res.request().method() === 'GET',
  )
  const dialog = await openSettingsPopover(page)
  const catalogRes = await catalogPromise
  assert.equal(catalogRes.status(), 200)
  const parsedCatalog = SwarmModelsApiResponseSchema.parse(await catalogRes.json())
  const hasFlash = parsedCatalog.models.some(
    (m) => m.provider === PROVIDER_ID && m.id === MODEL_A && m.metadata_status === 'ready',
  )
  const hasPro = parsedCatalog.models.some(
    (m) => m.provider === PROVIDER_ID && m.id === MODEL_B && m.metadata_status === 'ready',
  )
  assert(hasFlash && hasPro, 'Expected deepseek-flash and deepseek-v4-pro in live catalog')

  const modelSelect = dialog.getByLabel('Executor model')
  const effortSelect = dialog.getByLabel('Executor effort')
  await modelSelect.waitFor()
  await effortSelect.waitFor()
  assert(!(await modelSelect.isDisabled()))
  assert(!(await effortSelect.isDisabled()))
  await page.screenshot({
    path: join(output, 'settings-blank.png'),
    animations: 'disabled',
    mask: [page.getByText(/token=|\/Users\/|\/tmp\/|\/home\//)],
  })

  await page.route('**/api/agy-swarm/models', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        models: [
          {
            provider: PROVIDER_ID,
            id: MODEL_B,
            display_name: 'DeepSeek-V4-Pro',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High' },
            ],
            defaultEffort: 'high',
            metadata_status: 'ready',
          },
          {
            provider: PROVIDER_ID,
            id: 'meta-broken',
            display_name: 'Broken Meta',
            efforts: [],
            metadata_status: 'unavailable',
          },
        ],
        unavailable_providers: ['offline-gw'],
      }),
    })
  })
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })

  const partialDialog = await openSettingsPopover(page)
  await partialDialog.getByText(/Unavailable providers: offline-gw/).waitFor()
  await partialDialog
    .getByLabel('Executor model')
    .selectOption(JSON.stringify([PROVIDER_ID, 'meta-broken']))
  await partialDialog.getByText(/Effort metadata unavailable/).waitFor()
  await partialDialog.getByLabel('Max live workers').fill('12')
  const resetBtn = partialDialog.getByRole('button', { name: 'Reset', exact: true })
  assert(!(await resetBtn.isDisabled()), 'Reset must stay usable on partial/metadata failure')
  await partialDialog.getByLabel('Executor model').selectOption(KEY_B)
  await partialDialog.getByRole('button', { name: 'Retry', exact: true }).waitFor()

  await page.unroute('**/api/agy-swarm/models')
  await page.route('**/api/agy-swarm/models', async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Model catalog is unavailable.' }),
    })
  })
  await partialDialog.getByRole('button', { name: 'Retry', exact: true }).click()
  await partialDialog.getByText(/Model catalog unavailable/).waitFor()
  assert(!(await resetBtn.isDisabled()), 'Reset must stay usable when catalog fails with 503')
  await resetBtn.click()
  assert.equal(await partialDialog.getByLabel('Max live workers').inputValue(), '8')
  await partialDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await partialDialog.waitFor({ state: 'hidden' })
  await page.unroute('**/api/agy-swarm/models')

  assert.deepEqual(listBoardDirs(dshHome), [], 'Opening/retrying settings must create no board')
  evidence['blankSession'] = {
    catalogStatus: catalogRes.status(),
    modelCount: parsedCatalog.models.length,
    partialFailureIsolated: true,
    metadataFailureIsolated: true,
    error503ResetUsable: true,
    boardsCreated: 0,
  }
}

async function openNewReviewSession(page: Page) {
  const { button, input } = view(page)
  const hero = page.getByText('Into the Unknown', { exact: true })
  if (!(await hero.isVisible())) {
    await button('New session').filter({ hasText: 'New Session' }).click()
    await hero.waitFor()
  }
  await button('Choose workspace').getByText('Review', { exact: true }).waitFor()
  await input.click()
}

export async function verifySettingsRuntime(
  page: Page,
  browser: Browser,
  launchUrl: string,
  provider: Provider,
  workspace: string,
  dshHome: string,
  output: string,
  evidence: Record<string, unknown>,
) {
  const { activate, bar } = view(page)
  const briefs = {
    'set-existing': 'Stay on initial inherited model.',
    'set-batch-1': 'Run batch slice on low effort.',
    'set-batch-2': 'Run batch slice on low effort.',
    'set-r2': 'Run on second concurrent root.',
    'set-high': 'Run on deepseek-v4-pro at high.',
    'set-fork': 'Fork coordinator under Executor settings.',
    'set-helper': 'Fresh helper spawned by forked parent.',
    'set-qa': 'Verify read-only confinement under settings.',
    'set-reset': 'Inherit caller after Reset.',
  } as const
  for (const [name, brief] of Object.entries(briefs)) {
    provider.registerPrompt(name, brief)
  }

  await openNewReviewSession(page)
  const goal1 = '/swarmit SETTINGS_ROOT_ONE verify live Executor model routing.'
  await activate(goal1)
  const nextRoot1 = (expectError: boolean | null = false) =>
    provider.nextMatching(
      (t) => t.actor === 'coordinator' && t.text.some((s) => s.includes('SETTINGS_ROOT_ONE')),
      'SETTINGS_ROOT_ONE',
      expectError,
    )
  const nextRoot2 = (expectError: boolean | null = false) =>
    provider.nextMatching(
      (t) => t.actor === 'coordinator' && t.text.some((s) => s.includes('SETTINGS_ROOT_TWO')),
      'SETTINGS_ROOT_TWO',
      expectError,
    )

  let root1 = await nextRoot1()
  const root1Model = root1.model ?? MODEL_A
  root1.call('swarm', { action: 'add', name: 'set-existing', brief: briefs['set-existing'] })
  root1 = await nextRoot1()
  const existingAdded = addResultSchema.parse(JSON.parse(root1.result)).members[0]!
  let existingWorker = await provider.next('set-existing')
  const existingReqModel = existingWorker.model
  const existingHeader = await readFirstNonInheritedRequestConfig(
    dshHome,
    existingAdded.conversation_id,
  )
  assert.equal(existingReqModel, root1Model)
  assert.equal(existingHeader.model, root1Model)
  existingWorker.call('read_board', { since: 0 })
  existingWorker = await provider.next('set-existing')
  existingWorker.call('swarm_wait', { since: 1, mentions_only: true })
  await bar.waitFor()

  const root2Page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1570, height: 920 },
  })
  root2Page.setDefaultTimeout(12500)
  await handlePreviewNotice(root2Page)
  try {
    await root2Page.goto(launchUrl)
    await view(root2Page).button('Plugins').waitFor()
    await openNewReviewSession(root2Page)
    await view(root2Page).activate('/swarmit SETTINGS_ROOT_TWO concurrent root.')
    let root2 = await nextRoot2()

    const dlg1 = await openSettingsPopover(page)
    await dlg1.getByLabel('Executor model').selectOption(KEY_B)
    await dlg1.getByLabel('Executor effort').selectOption('low')
    await dlg1.getByRole('button', { name: 'Save Executor', exact: true }).click()
    await dlg1.getByText(/Saved\./).waitFor()
    await dlg1.getByRole('button', { name: 'Cancel', exact: true }).click()
    await dlg1.waitFor({ state: 'hidden' })

    const patchAfterLow = readPatchText(dshHome)
    assert(!patchAfterLow.includes('executorProvider'), 'Executor must not write cordis.patch.yml')
    assert(!patchAfterLow.includes('executorModel'), 'Executor must not write cordis.patch.yml')
    assert(!patchAfterLow.includes('executorEffort'), 'Executor must not write cordis.patch.yml')
    assert(await bar.isVisible(), 'Executor save must not tear down running swarm')

    root1.call('swarm', {
      action: 'add',
      name: 'set-batch',
      n: 2,
      brief: briefs['set-batch-1'],
    })
    root1 = await nextRoot1()
    const batchAdded = addResultSchema.parse(JSON.parse(root1.result)).members
    assert.equal(batchAdded.length, 2)
    const b1 = await provider.next('set-batch-1')
    const b2 = await provider.next('set-batch-2')
    const b1Header = await readFirstNonInheritedRequestConfig(
      dshHome,
      batchAdded[0]!.conversation_id,
    )
    const b2Header = await readFirstNonInheritedRequestConfig(
      dshHome,
      batchAdded[1]!.conversation_id,
    )
    assert.equal(b1.model, MODEL_B)
    assert.equal(b1.effort, 'low')
    assert.equal(b1Header.model, MODEL_B)
    assert.equal(b1Header.reasoningEffort, 'low')
    assert.equal(b2.model, MODEL_B)
    assert.equal(b2.effort, 'low')
    assert.equal(b2Header.model, MODEL_B)
    assert.equal(b2Header.reasoningEffort, 'low')
    b1.call('read_board', { since: 0 })
    ;(await provider.next('set-batch-1')).say('Batch 1 done.')
    b2.call('read_board', { since: 0 })
    ;(await provider.next('set-batch-2')).say('Batch 2 done.')

    root2.call('swarm', { action: 'add', name: 'set-r2', brief: briefs['set-r2'] })
    root2 = await nextRoot2()
    const r2Added = addResultSchema.parse(JSON.parse(root2.result)).members[0]!
    root2.say('Root 2 delegated.')
    const r2Worker = await provider.next('set-r2')
    const r2Header = await readFirstNonInheritedRequestConfig(dshHome, r2Added.conversation_id)
    assert.equal(r2Worker.model, root1Model)
    assert.equal(r2Header.model, root1Model)
    r2Worker.call('post_message', {
      to: ['@coordinator'],
      text: '@coordinator [done] Root 2 worker done.',
    })
    ;(await provider.next('set-r2')).say('Root 2 worker done.')
    root2 = await nextRoot2()
    root2.call('post_message', { to: [], text: '[done] Root 2 complete.' })
    root2 = await nextRoot2()
    root2.say('Root 2 complete.')

    const dlg2 = await openSettingsPopover(page)
    await dlg2.getByLabel('Executor model').scrollIntoViewIfNeeded()
    await dlg2.getByLabel('Executor effort').selectOption('high')
    await page.screenshot({
      path: join(output, 'settings-saved.png'),
      animations: 'disabled',
      mask: [page.getByText(/token=|\/Users\/|\/tmp\/|\/home\//)],
    })
    await dlg2.getByRole('button', { name: 'Save Executor', exact: true }).click()
    await dlg2.getByText(/Saved\./).waitFor()
    await dlg2.getByRole('button', { name: 'Cancel', exact: true }).click()
    await dlg2.waitFor({ state: 'hidden' })
    assert(!readPatchText(dshHome).includes('executorEffort'))

    root1.say('Ready to fork after one completed turn.')
    await view(page).text('Ready to fork after one completed turn.').waitFor()
    await view(page).send('Proceed with high effort, fork, helper, and verifier checks.')
    root1 = await nextRoot1()

    root1.call('post_message', {
      to: ['@set-existing'],
      text: '@set-existing Confirm unchanged model.',
    })
    root1 = await nextRoot1()
    const existingWake = await provider.next('set-existing')
    assert.equal(existingWake.model, root1Model, 'Existing member must keep initial model')
    existingWake.call('read_board', { since: 1 })
    ;(await provider.next('set-existing')).say('Still on initial model.')

    root1.call('swarm', { action: 'add', name: 'set-high', brief: briefs['set-high'] })
    root1 = await nextRoot1()
    const highAdded = addResultSchema.parse(JSON.parse(root1.result)).members[0]!
    const highWorker = await provider.next('set-high')
    const highHeader = await readFirstNonInheritedRequestConfig(dshHome, highAdded.conversation_id)
    assert.equal(highWorker.model, MODEL_B)
    assert.equal(highWorker.effort, 'high')
    assert.equal(highHeader.model, MODEL_B)
    assert.equal(highHeader.reasoningEffort, 'high')
    highWorker.call('read_board', { since: 0 })
    ;(await provider.next('set-high')).say('High effort done.')

    provider.idle()
    root1.call('read_board', { since: 0 })
    root1 = await nextRoot1()
    const headBeforeBadAdd = Number(/"head":(\d+)/u.exec(root1.result)?.[1] ?? '-1')
    assert(headBeforeBadAdd > 0)
    root1.call('swarm', {
      action: 'add',
      name: 'bad-add',
      provider: PROVIDER_ID,
      model: MODEL_A,
      brief: 'Must be rejected.',
    })
    root1 = await nextRoot1(false)
    assert(
      root1.result.includes('"ok":false') &&
        root1.result.includes('"code":"invalid_request"') &&
        root1.result.includes('/swarmit settings'),
      'Expected invalid_request rejecting add.model: ' + root1.result,
    )
    root1.call('read_board', { since: 0 })
    root1 = await nextRoot1()
    const headAfterBadAdd = Number(/"head":(\d+)/u.exec(root1.result)?.[1] ?? '-1')
    assert.equal(headAfterBadAdd, headBeforeBadAdd, 'Rejected add must create no board post')
    provider.idle()

    root1.call('swarm', {
      action: 'add',
      name: 'set-fork',
      fork: 'coordinator',
      brief: briefs['set-fork'],
    })
    root1 = await nextRoot1()
    const forkAdded = addResultSchema.parse(JSON.parse(root1.result)).members[0]!
    const forkReq = await provider.next('set-fork')
    const forkHeader = await readFirstNonInheritedRequestConfig(dshHome, forkAdded.conversation_id)
    assert.equal(forkReq.model, MODEL_B, 'forkReq.model')
    assert.equal(forkReq.effort, 'high', 'forkReq.effort')
    assert.equal(forkHeader.model, MODEL_B, 'forkHeader.model')
    assert.equal(forkHeader.reasoningEffort, 'high', 'forkHeader.reasoningEffort')

    forkReq.call('swarm', {
      action: 'add',
      name: 'set-helper',
      brief: briefs['set-helper'],
    })
    const helperReq = await provider.next('set-helper')
    assert.equal(helperReq.model, MODEL_B)
    assert.equal(helperReq.effort, 'high')
    assert(
      !helperReq.text.some((s) => s.includes('Ready to fork after one completed turn.')),
      'Fresh helper of forked parent must not inherit fork transcript',
    )
    helperReq.call('read_board', { since: 0 })
    ;(await provider.next('set-helper')).say('Fresh helper completed cleanly.')
    const forkAfterHelper = await provider.next('set-fork')
    const helperAdded = addResultSchema.parse(JSON.parse(forkAfterHelper.result)).members[0]!
    const helperHeader = await readFirstNonInheritedRequestConfig(
      dshHome,
      helperAdded.conversation_id,
    )
    assert.equal(helperHeader.model, MODEL_B)
    assert.equal(helperHeader.reasoningEffort, 'high')
    forkAfterHelper.call('read_board', { since: 0 })
    ;(await provider.next('set-fork')).say('Fork parent done.')

    const marker = join(workspace, 'settings-qa-marker.txt')
    writeFileSync(marker, 'settings-ro-ok')
    root1.call('swarm', {
      action: 'add',
      name: 'set-qa',
      role: 'verifier',
      brief: briefs['set-qa'],
    })
    root1 = await nextRoot1()
    const qaAdded = addResultSchema.parse(JSON.parse(root1.result)).members[0]!
    const qaFirstReq = await provider.next('set-qa')
    let qaWorker = qaFirstReq
    const qaHeader = await readFirstNonInheritedRequestConfig(dshHome, qaAdded.conversation_id)
    assert.equal(qaFirstReq.model, MODEL_B)
    assert.equal(qaFirstReq.effort, 'high')
    assert.equal(qaHeader.model, MODEL_B)
    assert.equal(qaHeader.reasoningEffort, 'high')
    let qaWriteDenied = false
    if (qaWorker.tools.includes('bash')) {
      qaWorker.call('bash', {
        command: 'printf changed > settings-qa-marker.txt',
        description: 'Confirm read-only Verifier confinement',
      })
      qaWorker = await provider.next('set-qa', null)
      qaWriteDenied =
        /denied|not permitted|read-only|blocked|not allowed/i.test(qaWorker.result) &&
        readFileSync(marker, 'utf8') === 'settings-ro-ok'
      assert(qaWriteDenied, 'Expected read-only Verifier write denial: ' + qaWorker.result)
    }
    qaWorker.call('read_board', { since: 0 })
    ;(await provider.next('set-qa')).say('Verifier check done.')

    const staleDlgA = await openSettingsPopover(page)
    await staleDlgA.getByLabel('Max live workers').fill('10')

    const staleDlgB = await openSettingsPopover(root2Page)
    await staleDlgB.getByLabel('Max live workers').fill('9')
    await staleDlgB.getByRole('button', { name: 'Save', exact: true }).click()
    await staleDlgB.waitFor({ state: 'hidden' })

    await staleDlgA.getByRole('button', { name: 'Save', exact: true }).click()
    await staleDlgA.getByText(/Unable to save settings/).waitFor()
    assert(readPatchText(dshHome).includes('maxLiveWorkers: 9'))

    await staleDlgA.getByRole('button', { name: 'Reset', exact: true }).click()
    await staleDlgA.getByRole('button', { name: 'Save', exact: true }).click()
    await staleDlgA.waitFor({ state: 'hidden' })

    const patchAfterReset = readPatchText(dshHome)
    assert(!patchAfterReset.includes('maxLiveWorkers:'), 'maxLiveWorkers remained after Reset')

    const followDlg = await openSettingsPopover(page)
    await followDlg.getByLabel('Executor model').selectOption('')
    await followDlg.getByRole('button', { name: 'Save Executor', exact: true }).click()
    await followDlg.getByText(/Saved\./).waitFor()
    await followDlg.getByRole('button', { name: 'Cancel', exact: true }).click()
    await followDlg.waitFor({ state: 'hidden' })

    root1.call('swarm', { action: 'add', name: 'set-reset', brief: briefs['set-reset'] })
    root1 = await nextRoot1()
    const resetAdded = addResultSchema.parse(JSON.parse(root1.result)).members[0]!
    const resetWorker = await provider.next('set-reset')
    const resetHeader = await readFirstNonInheritedRequestConfig(
      dshHome,
      resetAdded.conversation_id,
    )
    assert.equal(resetWorker.model, root1Model)
    assert.equal(resetHeader.model, root1Model)
    resetWorker.call('read_board', { since: 0 })
    ;(await provider.next('set-reset')).say('Post-reset worker done.')

    root1.call('post_message', { to: [], text: '[done] Settings verification complete.' })
    root1 = await nextRoot1()
    root1.say('Settings verification complete.')
    await bar.waitFor({ state: 'hidden' })
    provider.idle()

    evidence['runtime'] = {
      coordinatorModel: root1Model,
      existingUnchanged: {
        providerModel: existingReqModel,
        header: existingHeader,
        afterSaveWakeModel: existingWake.model,
      },
      batchLow: [
        { providerModel: b1.model, providerEffort: b1.effort, header: b1Header },
        { providerModel: b2.model, providerEffort: b2.effort, header: b2Header },
      ],
      secondRootLow: {
        providerModel: r2Worker.model,
        providerEffort: r2Worker.effort,
        header: r2Header,
      },
      nextAddHigh: {
        providerModel: highWorker.model,
        providerEffort: highWorker.effort,
        header: highHeader,
      },
      addWithModelRejectedNoSideEffects: true,
      explicitFork: {
        providerModel: forkReq.model,
        providerEffort: forkReq.effort,
        header: forkHeader,
      },
      freshHelperOfForkedParent: {
        providerModel: helperReq.model,
        providerEffort: helperReq.effort,
        header: helperHeader,
      },
      verifierConfinement: {
        providerModel: qaFirstReq.model,
        providerEffort: qaFirstReq.effort,
        header: qaHeader,
        writeDenied: qaWriteDenied,
      },
      staleRevisionRefused: true,
      resetClearedOverrides: true,
      postResetInherited: {
        providerModel: resetWorker.model,
        header: resetHeader,
      },
    }
  } finally {
    await root2Page.close().catch(() => undefined)
  }
}
