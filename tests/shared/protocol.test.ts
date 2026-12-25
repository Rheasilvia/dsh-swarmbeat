import { describe, expect, expectTypeOf, it } from 'vitest'
import * as sharedModule from '@shared'
import {
  addressesChannel,
  addressesMember,
  applyMemberLifecycleTransition,
  BoardMessagesResponseSchema,
  BoardOverviewResponseSchema,
  buildForkNotice,
  buildForkPreamble,
  buildHeadHookNotice,
  buildModelSwitchNotice,
  buildQuotaWarningNotice,
  buildRestartRecoveryNotice,
  canStageArtifact,
  canSuggestPrompt,
  canSwitchMemberModel,
  createStageArtifactDedupeKey,
  DecoratedBoardMessageSchema,
  deriveForkSourceState,
  deriveMemberState,
  evaluateMemberPostWake,
  formatMemberParkedOn,
  getRoleCapabilities,
  inferStageArtifactKind,
  isAllowedStageLoopbackUrl,
  isAuxiliaryMember,
  isCoordinatorMember,
  isExplicitStageArtifact,
  isLegacyInactiveStatus,
  isMemberStarting,
  isMemberWakeBlocked,
  isMonitorName,
  isNarratorMember,
  isNarratorName,
  isPassiveIgnoredStageTarget,
  isPassiveWatchStageKind,
  isSwarmRegisteredCommand,
  isSwarmSettingsInvocation,
  isValidChannelName,
  isValidMemberName,
  isVerifierName,
  matchGroupMembers,
  memberWorkspacesOf,
  NATIVE_MEMBER_KEYS,
  normalizeLegacyMemberRole,
  normalizeMemberPhase,
  normalizeMemberStatus,
  normalizePromptSuggestionText,
  normalizeStageLoopbackUrl,
  normalizeStageRelativePath,
  NullableSwarmProjectionSnapshotSchema,
  parseCanonicalMemberRole,
  parseMentions,
  parseSwarmOverviewView,
  resolveEffectiveRole,
  ROLE_CAPABILITIES,
  seesAllChannels,
  STAGE_ARTIFACT_KINDS,
  StageArtifactKindSchema,
  StageArtifactViewSchema,
  StageSnapshotSchema,
  stripCode,
  SWARM_ACTION_NAMES,
  SWARM_CHANNEL_OPS,
  SWARM_DEFAULT_PAGE_BYTES,
  SWARM_DEPRECATED_COMMAND,
  SWARM_DISPLAY_COMMANDS,
  SWARM_MAX_LIVE_WORKERS_DEFAULT,
  SWARM_MAX_LIVE_WORKERS_MAX,
  SWARM_MAX_LIVE_WORKERS_MIN,
  SWARM_MAX_POST_BYTES,
  SWARM_MEMBER_ROLES,
  SWARM_MEMBER_STATES,
  SWARM_PLUGIN_CONFIG_DEFAULTS,
  SWARM_PRIMARY_COMMAND,
  SWARM_PROMPT_SUGGESTION_MAX_CHARS,
  SWARM_REGISTERED_COMMANDS,
  SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
  SWARM_SETTINGS_SUBCOMMAND,
  SWARM_SILENT_USER_WAIT_REMINDER,
  SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
  SWARM_TOOL_NAMES,
  SWARM_TOPIC_MAX_BYTES,
  SWARM_WORKSPACE_MODES,
  SwarmGraphSnapshotSchema,
  SwarmOverviewViewSchema,
  SwarmProjectionSnapshotSchema,
  SwarmPromptSuggestionViewSchema,
  SwarmMultiplexedSseFrameSchema,
  SwarmSseFrameSchema,
  SwarmStateEventRecordSchema,
  WorkspaceDescriptorSchema,
  type ForkNoticeOptions,
  type ForkSourceState,
  type NativeMemberRecord,
  type RestartRecoveryNoticeOptions,
  type StageArtifactKind,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmActionName,
  type SwarmChannelOp,
  type SwarmDisplayCommand,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmPromptSuggestionView,
  type SwarmRegisteredCommand,
  type SwarmWorkspaceMode,
} from '@shared'
import { assembleSystemPrompt, buildMonitorTickPrompt, buildSystemPrompt } from '@shared/prompts'

describe('protocol package', () => {
  it('exposes canonical protocol constants, strict native member keys, and prunes dead exports', () => {
    expect(SWARM_MAX_POST_BYTES).toBe(65536)
    expect(SWARM_DEFAULT_PAGE_BYTES).toBe(32768)
    expect(SWARM_MAX_LIVE_WORKERS_MIN).toBe(1)
    expect(SWARM_MAX_LIVE_WORKERS_MAX).toBe(32)
    expect(SWARM_MAX_LIVE_WORKERS_DEFAULT).toBe(8)
    expect(SWARM_PLUGIN_CONFIG_DEFAULTS).toEqual({
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
      executorProvider: '',
      executorModel: '',
      executorEffort: '',
    })
    expect(SWARM_TOPIC_MAX_BYTES).toBe(1024)
    expect(SWARM_SETTINGS_SUBCOMMAND).toBe('settings')
    expect(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE.trim().length).toBeGreaterThan(0)
    expect(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE).toContain('cordis.patch.yml')
    expect(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE).not.toContain('SwarmBeat activated.')
    expect(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE).not.toMatch(/^Swarm session "/)
    expect(isSwarmSettingsInvocation('swarmit', 'settings')).toBe(true)
    expect(isSwarmSettingsInvocation('swarmit', '  SETTINGS \n')).toBe(true)
    expect(isSwarmSettingsInvocation('swarmit', '')).toBe(false)
    expect(isSwarmSettingsInvocation('swarmit', 'settings page is broken')).toBe(false)
    expect(isSwarmSettingsInvocation('swarmit', 'settings extra')).toBe(false)
    expect(isSwarmSettingsInvocation('beat', 'settings')).toBe(false)
    expect(isSwarmSettingsInvocation('agy-swarm', 'settings')).toBe(false)
    expect(SWARM_MEMBER_ROLES).toEqual(['coordinator', 'worker', 'monitor', 'narrator'])
    expect(SWARM_MEMBER_STATES).toEqual(['working', 'waiting', 'stopped', 'killed'])
    expect(SWARM_WORKSPACE_MODES).toEqual(['inherit', 'share', 'branch'])
    expect(SWARM_PRIMARY_COMMAND).toBe('swarmit')
    expect(SWARM_DEPRECATED_COMMAND).toBe('beat')
    expect(SWARM_REGISTERED_COMMANDS).toEqual(['swarmit', 'beat'])
    expect(SWARM_DISPLAY_COMMANDS).toEqual(['swarmit', 'beat', 'agy-swarm'])
    expect(isSwarmRegisteredCommand('swarmit')).toBe(true)
    expect(isSwarmRegisteredCommand('beat')).toBe(true)
    expect(isSwarmRegisteredCommand('agy-swarm')).toBe(false)
    expect(isSwarmRegisteredCommand(undefined)).toBe(false)
    expectTypeOf<SwarmRegisteredCommand>().toEqualTypeOf<'swarmit' | 'beat'>()
    expectTypeOf<SwarmDisplayCommand>().toEqualTypeOf<'swarmit' | 'beat' | 'agy-swarm'>()
    expect(NATIVE_MEMBER_KEYS).toHaveLength(15)
    expectTypeOf<keyof NativeMemberRecord>().toEqualTypeOf<(typeof NATIVE_MEMBER_KEYS)[number]>()
    expectTypeOf<SwarmMemberRole>().toEqualTypeOf<
      'coordinator' | 'worker' | 'monitor' | 'narrator'
    >()
    expectTypeOf<SwarmWorkspaceMode>().toEqualTypeOf<'inherit' | 'share' | 'branch'>()

    const prunedExports = [
      'isNameCharacter',
      'baseNameOf',
      'isPlaceholderName',
      'isReservedMemberName',
      'isReservedChannelName',
      'createSwarmId',
      'SWARM_PLACEHOLDER_NAMES',
      'SWARM_RESERVED_NAMES',
      'SWARM_RESERVED_CHANNELS',
      'SWARM_PROTOCOL_VERSION',
      'getSwarmProtocolDescriptor',
      'normalizeDshSubagentName',
    ]
    for (const key of prunedExports) {
      expect(key in sharedModule).toBe(false)
    }
  })

  it('parses mentions case-insensitively and enforces word boundaries', () => {
    const simple = parseMentions('@Parser please take this', { roster: ['parser'] })
    expect(simple.names).toEqual(['parser'])
    expect(simple.all).toBe(false)

    const boundary = parseMentions('@parserx is not @parser and foo@parser', {
      roster: ['parser', 'parserx'],
    })
    expect(boundary.names).toEqual(['parserx', 'parser'])

    const onlyPrefix = parseMentions('@parserx', { roster: ['parser'] })
    expect(onlyPrefix.names).toEqual([])
    expect(onlyPrefix.unknown).toEqual(['parserx'])
  })

  it('handles @all, @#channel, and ignores @#main', () => {
    const parsed = parseMentions('@all and @#parser but not @#main', {
      roster: ['alpha'],
      channels: ['main', 'parser'],
    })
    expect(parsed.all).toBe(true)
    expect(parsed.channels).toEqual(['parser'])
  })

  it('ignores mentions inside fenced code blocks and inline code including multi-backtick spans', () => {
    const text = '```\n@alpha\n```\n~~~\n@alpha\n~~~\n`@alpha` ``@alpha`` ```@alpha``` @beta'
    expect(stripCode(text)).not.toContain('@alpha')
    const parsed = parseMentions(text, { roster: ['alpha', 'beta'] })
    expect(parsed.names).toEqual(['beta'])

    const nestedTicks = '`` `@alpha` @name `` ````foo ``` @alpha```` ``unclosed @beta'
    expect(stripCode(nestedTicks)).not.toContain('@alpha')
    const parsedNested = parseMentions(nestedTicks, { roster: ['alpha', 'beta'] })
    expect(parsedNested.names).toEqual(['beta'])
    expect(parsedNested.placeholders).toEqual([])
  })

  it('scans @#channel on raw text without member suffix heuristics and tracks @#main tokens', () => {
    const rawChannelText = '`@alpha` `@#parser`\n```\n@#main\n```\n@beta'
    const parsedRaw = parseMentions(rawChannelText, {
      roster: ['alpha', 'beta'],
      channels: ['parser'],
    })
    expect(parsedRaw.names).toEqual(['beta'])
    expect(parsedRaw.channels).toEqual(['parser'])
    expect(parsedRaw.ordered).toContainEqual({ type: 'main-channel', value: 'main' })

    const noSuffix = parseMentions(
      '@#main.x @#main(x) @#main//x @#ops.x @#ops(x) @#ops//x @#ghost.x',
      { channels: ['ops'] },
    )
    expect(noSuffix.ordered.filter((entry) => entry.type === 'main-channel')).toHaveLength(3)
    expect(noSuffix.channels).toEqual(['ops'])
    expect(noSuffix.unknown).toEqual(['#ghost'])
    expect(noSuffix.ordered).toContainEqual({ type: 'unknown', value: '#ghost' })

    const boundaryChannels = parseMentions(
      '@#main_x @#main1 @#main-2 @#all @#here @#1bad @#bad_name',
      { channels: [] },
    )
    expect(boundaryChannels.ordered.filter((entry) => entry.type === 'main-channel')).toHaveLength(
      0,
    )
    expect(boundaryChannels.unknown).toEqual(['#main1', '#main-2'])
  })

  it('narrows placeholder mentions to mention/name (plain and angle-bracket) and addresses numbered groups', () => {
    const nonPlaceholders = [
      'member',
      'members',
      'channel',
      'channels',
      'agent',
      'agents',
      'worker',
      'workers',
      'someone',
      'somebody',
      'user',
      'team',
      'group',
      'prefix',
    ]
    const nonPlaceholderParsed = parseMentions(
      nonPlaceholders.map((token) => `@${token}`).join(' '),
      { roster: ['alpha'] },
    )
    expect(nonPlaceholderParsed.placeholders).toEqual([])
    expect(nonPlaceholderParsed.unknown).toEqual(nonPlaceholders)

    const parsedPlaceholders = parseMentions(
      '@name @mention @<Name> @<MENTION> `@name` `@<mention>` @alpha',
      { roster: ['alpha'] },
    )
    expect(parsedPlaceholders.placeholders).toEqual(['name', 'mention', '<name>', '<mention>'])
    expect(parsedPlaceholders.names).toEqual(['alpha'])

    const callPlaceholder = parseMentions(
      '@mention(x) @name(y) @mention.py @mention//x @mention/x',
      {
        roster: ['alpha'],
      },
    )
    expect(callPlaceholder.placeholders).toEqual(['mention', 'name'])

    const groupParsed = parseMentions('@fix please take slice 2', {
      roster: ['fix-1', 'fix-2', 'fix-10', 'fix-0', 'fix-01'],
    })
    expect(groupParsed.names).toEqual(['fix'])
    expect(addressesMember(groupParsed, { name: 'fix-2' })).toBe(true)
    expect(addressesMember(groupParsed, { name: 'fix-10' })).toBe(true)
    expect(addressesMember(groupParsed, { name: 'fix-0' })).toBe(false)
    expect(addressesMember(groupParsed, { name: 'fix-01' })).toBe(false)
    expect(parseMentions('@fix please', { roster: ['fix-0', 'fix-01'] })).toMatchObject({
      names: [],
      unknown: ['fix'],
    })
    expect(
      matchGroupMembers('Fix', ['fix-0', 'fix-01', 'fix-1', 'fix-10', 'fix-2', 'other-1', 'fix-a']),
    ).toEqual(['fix-1', 'fix-10', 'fix-2'])
    expect(matchGroupMembers('', ['fix-1', '-1'])).toEqual([])
    expect(addressesMember(parseMentions('@all', { roster: [] }), { name: 'alpha-2' })).toBe(true)
    expect(addressesMember(parseMentions('@beta', { roster: ['beta'] }), { name: 'alpha-2' })).toBe(
      false,
    )
  })

  it('ignores path segments and escaped member handles in reports without dropping real mentions', () => {
    const parsed = parseMentions(
      'No fetch/import()/@import in src/@all. See example.test/@alpha or @@beta. @coordinator review @gamma.',
      { roster: ['coordinator', 'alpha', 'beta', 'gamma'] },
    )
    expect(parsed.names).toEqual(['coordinator', 'gamma'])
    expect(parsed.unknown).toEqual([])
    expect(parsed.all).toBe(false)
  })

  it('enforces Unicode name-rune boundaries and member non-mention suffix heuristics', () => {
    const unicode = parseMentions(
      '@Pärser @数据 ä@alpha 1@alpha @thisisaverylongunknownname12345',
      {
        roster: ['pärser', '数据', 'alpha'],
      },
    )
    expect(unicode.names).toEqual(['pärser', '数据'])
    expect(unicode.unknown).toEqual(['thisisaverylongunknownname12345'])

    const ignoredSuffixes = parseMentions(
      '@alpha//x @alpha() @decorator(arg) @alpha/bar @alpha/.env @alpha.py @alpha.1 @alpha._ pkg@1.0/index user@host.com',
      { roster: ['alpha', 'decorator'] },
    )
    expect(ignoredSuffixes.names).toEqual([])
    expect(ignoredSuffixes.unknown).toEqual([])

    const kept = parseMentions('@alpha/(...) @alpha. @alpha. Next @alpha.-', {
      roster: ['alpha'],
    })
    expect(kept.names).toEqual(['alpha'])
    expect(kept.ordered.filter((entry) => entry.type === 'name')).toHaveLength(4)
  })

  it('validates worker/channel reservations and seesAllChannels', () => {
    expect(isValidMemberName('all')).toBe(false)
    expect(isValidMemberName('coordinator')).toBe(false)
    expect(isValidMemberName('coordinator-1')).toBe(false)
    expect(isValidMemberName('coordinator-helper')).toBe(false)
    expect(isValidMemberName('coordinator-foo')).toBe(false)
    expect(isValidMemberName('coordinator--1')).toBe(false)
    expect(isValidMemberName('--bad')).toBe(false)
    expect(isValidMemberName('-bad')).toBe(false)
    expect(isValidMemberName('_bad')).toBe(false)
    expect(isValidMemberName('API--V2')).toBe(false)
    expect(isValidMemberName('a'.repeat(25))).toBe(false)
    expect(isValidMemberName('a'.repeat(24))).toBe(true)
    expect(isValidMemberName('api--v2')).toBe(true)
    expect(isValidMemberName('bad--name')).toBe(true)
    expect(isValidMemberName('a--b')).toBe(true)
    expect(isValidMemberName('foo--')).toBe(true)
    expect(isValidMemberName('a---b')).toBe(true)
    expect(isValidMemberName('main')).toBe(true)
    expect(isValidMemberName('here')).toBe(true)
    expect(isValidMemberName('2-api_worker')).toBe(true)
    expect(isValidMemberName('alpha-1')).toBe(true)
    expect(isValidMemberName('a-b-c')).toBe(true)

    const doubleDashParsed = parseMentions('@api--v2 @pool--a please sync', {
      roster: ['api--v2', 'pool--a-1', 'pool--a-2'],
    })
    expect(doubleDashParsed.names).toEqual(['api--v2', 'pool--a'])
    expect(addressesMember(doubleDashParsed, { name: 'api--v2' })).toBe(true)
    expect(addressesMember(doubleDashParsed, { name: 'pool--a-2' })).toBe(true)

    expect(isValidChannelName('main')).toBe(false)
    expect(isValidChannelName('all')).toBe(false)
    expect(isValidChannelName('here')).toBe(false)
    expect(isValidChannelName('parser')).toBe(true)
    expect(isValidChannelName('parser-1')).toBe(true)
    expect(isValidChannelName('1-bad')).toBe(false)
    expect(isValidChannelName('bad_name')).toBe(false)

    const channelParsed = parseMentions('@#parser please check', { channels: ['parser'] })
    expect(seesAllChannels({ name: 'coordinator', role: 'coordinator' })).toBe(true)
    expect(seesAllChannels({ name: 'narrator-2', role: 'worker' })).toBe(true)
    expect(seesAllChannels({ name: 'monitor', role: 'worker' })).toBe(true)
    expect(isNarratorName('narrator-2')).toBe(true)
    expect(isMonitorName('monitor-1')).toBe(true)
    expect(
      addressesChannel(channelParsed, { name: 'coordinator', role: 'coordinator', channels: [] }),
    ).toBe(true)
    expect(
      addressesChannel(channelParsed, { name: 'narrator', role: 'narrator', channels: [] }),
    ).toBe(true)
    expect(
      addressesChannel(channelParsed, { name: 'monitor', role: 'monitor', channels: [] }),
    ).toBe(true)
    expect(addressesChannel(channelParsed, { name: 'alpha', role: 'worker', channels: [] })).toBe(
      false,
    )
    expect(
      addressesChannel(channelParsed, { name: 'alpha', role: 'worker', channels: ['parser'] }),
    ).toBe(true)
    expect(seesAllChannels({ name: 'alpha', role: 'worker', channels: ['*'] })).toBe(true)
    expect(seesAllChannels({ name: 'alpha', role: 'worker', channels: ['parser', '*'] })).toBe(true)
    expect(seesAllChannels({ name: 'alpha', role: 'worker', channels: ['parser'] })).toBe(false)
    expect(
      addressesChannel(channelParsed, { name: 'alpha', role: 'worker', channels: ['*'] }),
    ).toBe(true)
  })

  it('validates narrator view.json schema and builds fork/system prompts', () => {
    const validView = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 12,
      updated_at: '2026-12-10T04:00:00.000Z',
      headline: 'Two slices running in parallel',
      phase: { label: 'Build', index: 1, total: 3 },
      goal: { title: 'Implement protocol layer', line: 'Ship parser, board, and wake engine.' },
      running_summary: 'Parser finished; board tests running.',
      threads: [
        {
          id: 't-core',
          title: 'Core protocol',
          goal: 'Implement storage and wake',
          now: 'Verifier reviewing',
          workstreams: ['w-board'],
          attention: [],
        },
      ],
      workstreams: [
        {
          id: 'w-board',
          state: 'active',
          short: { title: 'Board store', line: 'Writing Tier 2 tests' },
          refs: ['#4', '@parser'],
        },
      ],
      attention: [],
      milestones: [],
      risks: [],
      now: { coordinator: 'Coordinating slices', parser: 'Waiting for review' },
    })
    expect(validView.version).toBe(1)
    expect(validView.as_of_seq).toBe(12)

    expect(() => parseSwarmOverviewView({ version: 2 })).toThrow()

    const narratorPayload = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 5,
      updated_at: '2026-12-10T07:42:12Z',
      goal: {
        title: 'calc.mjs swarm demo',
        line: 'Done: calc.mjs integrated, all 7 checks pass.',
      },
      headline: 'Done: calc.mjs with add and clamp is integrated into the root workspace.',
      phase: { label: 'Complete', index: 3, total: 3 },
      running_summary: 'Both steps finished.',
      now: {
        coordinator: 'Finished, posted done',
        math: 'Retired',
      },
      threads: [
        {
          id: 't-calc',
          title: 'calc.mjs demo',
          goal: 'Ship add and clamp module',
          now: 'Delivered calc.mjs',
          workstreams: ['ws-calc'],
          attention: ['att-review'],
        },
      ],
      workstreams: [
        {
          id: 'ws-calc',
          title: 'calc.mjs implementation',
          short: { title: 'Write calc.mjs', line: 'add and clamp pass all seven checks.' },
          owners: ['math'],
          state: 'done',
          note: 'Share workspace file verified.',
          refs: [{ seq: 3 }, { member: 'math' }],
        },
      ],
      milestones: [
        { id: 'm-brief', text: 'Math owns calc.mjs; coordinator integrates', refs: [{ seq: 1 }] },
      ],
      risks: [{ id: 'r-cost', text: 'Always-on member adds token cost', refs: [{ seq: 2 }] }],
      attention: [
        {
          id: 'att-review',
          kind: 'decision',
          severity: 'high',
          title: 'Review API signature',
          why: 'Need confirmation on clamp edge case',
          refs: [{ seq: 4 }],
          actions: [
            { type: 'open_conv', target: 'coordinator', label: 'Open coordinator' },
            { type: 'board_post', target: 3, label: 'Jump to #3' },
          ],
        },
      ],
    })
    expect(narratorPayload.workstreams[0]?.refs).toEqual(['#3', '@math'])
    expect(narratorPayload.milestones[0]?.title).toBe('Math owns calc.mjs; coordinator integrates')
    expect(narratorPayload.milestones[0]?.refs).toEqual(['#1'])
    expect(narratorPayload.risks[0]?.title).toBe('Always-on member adds token cost')
    expect(narratorPayload.risks[0]?.severity).toBe('med')
    expect(narratorPayload.attention[0]?.short).toEqual({
      title: 'Review API signature',
      line: 'Need confirmation on clamp edge case',
    })
    expect(narratorPayload.attention[0]?.actions).toEqual([
      { kind: 'open_conv', label: 'Open coordinator', target: 'coordinator' },
      { kind: 'board_post', label: 'Jump to #3', seq: 3 },
    ])

    expect(() =>
      parseSwarmOverviewView({
        version: 1,
        as_of_seq: 1,
        updated_at: '2026-12-10T07:42:12Z',
        headline: 'Bad milestone',
        phase: { label: 'Build', index: 1, total: 2 },
        milestones: [{ id: 'm-empty' }],
      }),
    ).toThrow()

    const preamble = buildForkPreamble({ target: 'api-2', source: 'coordinator' })
    expect(preamble).toBe(
      "You are @api-2. Everything before this turn is @coordinator's memory, copied when you were started, and @coordinator is still working with its own copy — so the plans in it are not assignments to you, and anything it was part-way through it is still doing. Follow your assignment in this turn, coordinate on the board, and do not repeat @coordinator's work.",
    )
    expect(
      buildForkPreamble({ target: 'api-2', source: 'coordinator', sourceState: 'active' }),
    ).toBe(preamble)

    const stoppedPreamble = buildForkPreamble({
      target: 'successor',
      source: 'alpha',
      sourceState: 'stopped',
    })
    expect(stoppedPreamble).toContain('You are @successor.')
    expect(stoppedPreamble).toContain("@alpha's memory")
    expect(stoppedPreamble).toContain('@alpha has stopped and will not continue')
    expect(stoppedPreamble).toContain('not assignments to you')
    expect(stoppedPreamble).not.toContain('still working')
    expect(stoppedPreamble).not.toContain('still doing')

    const killedPreamble = buildForkPreamble({
      target: 'successor',
      source: 'alpha',
      sourceState: 'killed',
    })
    expect(killedPreamble).toContain('You are @successor.')
    expect(killedPreamble).toContain("@alpha's memory")
    expect(killedPreamble).toContain('@alpha has been terminated and will not continue')
    expect(killedPreamble).toContain('not assignments to you')
    expect(killedPreamble).not.toContain('still working')
    expect(killedPreamble).not.toContain('still doing')

    const notice = buildForkNotice({
      sourceConversationId: 'conv-1',
      workspacePath: '/repo/workspaces/beta',
      sourceWorkspacePath: '/repo/workspaces/alpha',
    })
    expect(notice.startsWith('<fork_notice>\n')).toBe(true)
    expect(notice.endsWith('\n</fork_notice>')).toBe(true)
    expect(notice).toContain('conv-1')
    expect(notice).toContain('ctx.subagents')
    expect(notice).toContain('ctx.jobs')
    expect(notice).toContain('cannot be messaged, inspected, or killed')
    expect(notice).toContain('will send you no output')
    expect(notice).toContain('/repo/workspaces/beta')
    expect(notice).toContain('/repo/workspaces/alpha')
    expect(notice.toLowerCase()).not.toContain('artifact')
    expect(notice).not.toContain('run_command')

    const sameWorkspaceNotice = buildForkNotice({
      sourceConversationId: 'conv-2',
      workspacePath: '/repo',
      sourceWorkspacePath: '/repo',
    })
    expect(sameWorkspaceNotice).toContain('/repo')
    expect(sameWorkspaceNotice).not.toContain('Source workspace path')
    expect(sameWorkspaceNotice.toLowerCase()).not.toContain('artifact')

    const explicitArtifactNotice = buildForkNotice({
      sourceConversationId: 'conv-3',
      workspacePath: '/repo/workspaces/gamma',
      oldArtifactDir: '/old/artifacts',
      newArtifactDir: '/new/artifacts',
    })
    expect(explicitArtifactNotice).toContain('/old/artifacts')
    expect(explicitArtifactNotice).toContain('/new/artifacts')
    expect(explicitArtifactNotice).toContain('/repo/workspaces/gamma')
    const importantIndex = explicitArtifactNotice.indexOf('IMPORTANT:')
    const closeIndex = explicitArtifactNotice.indexOf('</fork_notice>')
    expect(importantIndex).toBeGreaterThan(0)
    expect(closeIndex).toBeGreaterThan(importantIndex)

    expect(
      buildModelSwitchNotice({
        actor: 'coordinator',
        model: 'deepseek/deepseek-reasoner',
        isSelf: false,
      }),
    ).toBe(
      'coordinator switched you to the model deepseek/deepseek-reasoner. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    )
    expect(
      buildModelSwitchNotice({
        actor: 'worker-1',
        model: 'deepseek/deepseek-reasoner',
        isSelf: false,
      }),
    ).toBe(
      '@worker-1 switched you to the model deepseek/deepseek-reasoner. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    )
    expect(
      buildModelSwitchNotice({
        actor: 'coordinator',
        model: 'deepseek/deepseek-reasoner',
        isSelf: true,
        targetRole: 'coordinator',
      }),
    ).toBe(
      'You switched to the model deepseek/deepseek-reasoner. Continue coordinating the swarm from where you left off.',
    )
    expect(
      buildModelSwitchNotice({
        actor: 'worker-1',
        model: 'deepseek/deepseek-reasoner',
        isSelf: true,
        targetRole: 'worker',
      }),
    ).toBe(
      'You switched to the model deepseek/deepseek-reasoner. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    )
    expect(
      buildModelSwitchNotice({
        actor: 'monitor',
        model: 'deepseek/deepseek-reasoner',
        isSelf: true,
        targetRole: 'monitor',
      }),
    ).toBe(
      'You switched to the model deepseek/deepseek-reasoner. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    )
    expect(buildQuotaWarningNotice({ model: 'mock-fast' })).toBe(
      '[quota] model mock-fast is low on quota (0% remaining) — check swarm{action:"models"} or switch models with swarm{action:"model"}.',
    )
    expect(
      buildQuotaWarningNotice({ model: 'mock-fast', remaining: '5%', resets: '12:00 UTC' }),
    ).toBe(
      '[quota] model mock-fast is low on quota (5% remaining, resets at 12:00 UTC) — check swarm{action:"models"} or switch models with swarm{action:"model"}.',
    )

    expect(buildSystemPrompt({ role: 'coordinator', name: 'coordinator' })).toContain(
      '# You are the swarm coordinator',
    )
    expect(assembleSystemPrompt({ role: 'worker', name: 'alpha' }).fullText).toContain('alpha')
    expect(buildSystemPrompt({ role: 'monitor', name: 'monitor' })).toContain(
      '# You are the swarm monitor',
    )
    expect(
      buildSystemPrompt({
        role: 'narrator',
        name: 'narrator',
        overviewFile: '/tmp/view.json',
      }),
    ).toContain('view.json')
    expect(buildMonitorTickPrompt()).toBe('[monitor] tick: check the swarm for a stall')
  })

  it('validates projection, wire messages, graph, overview responses, SSE frames, and state event records', () => {
    const validMember = {
      name: 'api',
      role: 'worker' as const,
      state: 'working' as const,
      status: 'working' as const,
      paused: false,
      finished: false,
      parked_on: '',
      read: 3,
      last_post: '00:01',
      model: 'deepseek-chat',
      channels: ['main'],
      home_channel: 'main',
      workspace: {
        kind: 'share' as const,
        path: '/tmp/ws/api',
        owned: true,
        worktree: undefined,
        note: 'isolated',
        forked_from: '/tmp/ws/seed',
      },
      fork_of: null,
      killed: false,
      conversation_id: 'conv-api',
      dsh_session_id: 'sess-api',
    }
    const validSnapshot = {
      swarmId: 'swarm-1',
      title: 'Test Swarm',
      head: 4,
      finished: false,
      counts: { members: 1, live: 1, waiting: 0, working: 1, killed: 0 },
      members: [validMember],
      channels: [
        {
          name: 'main',
          topic: 'default',
          created_by: 'coordinator',
          archived: false,
          default: true,
          subscribers: undefined,
        },
      ],
      latest_post: {
        seq: 4,
        agent: 'api',
        channel: 'main',
        time: '2026-12-10T10:00:00Z',
        preview: 'Ready',
      },
    }

    const parsedSnapshot = SwarmProjectionSnapshotSchema.parse(validSnapshot)
    expect(parsedSnapshot.swarmId).toBe('swarm-1')
    expect(Object.hasOwn(parsedSnapshot.members[0]!.workspace!, 'worktree')).toBe(false)
    expect(parsedSnapshot.members[0]!.workspace?.forked_from).toBe('/tmp/ws/seed')
    expect(Object.hasOwn(parsedSnapshot.channels[0]!, 'subscribers')).toBe(false)
    expect(NullableSwarmProjectionSnapshotSchema.parse(null)).toBeNull()
    expect(
      SwarmProjectionSnapshotSchema.safeParse({ swarmId: 'swarm-1', members: [] }).success,
    ).toBe(false)

    const validMessage = {
      seq: 4,
      agent: 'api',
      text: '@all check #4',
      time: '2026-12-10T10:00:00Z',
      channel: 'main',
      mentions: ['coordinator'],
      all: true as const,
      channel_mentions: undefined,
      via_channel: ['main'],
    }
    const parsedMessage = DecoratedBoardMessageSchema.parse(validMessage)
    expect(parsedMessage.all).toBe(true)
    expect(Object.hasOwn(parsedMessage, 'channel_mentions')).toBe(false)
    expect(DecoratedBoardMessageSchema.safeParse({ ...validMessage, all: false }).success).toBe(
      false,
    )
    expect(DecoratedBoardMessageSchema.safeParse({ ...validMessage, seq: 1.5 }).success).toBe(false)

    expect(
      SwarmGraphSnapshotSchema.safeParse({
        nodes: [{ id: 'api', role: 'worker', state: 'working' }],
        edges: [{ from: 'coordinator', to: 'api', weight: 2 }],
      }).success,
    ).toBe(true)
    expect(
      SwarmGraphSnapshotSchema.safeParse({
        nodes: [{ id: 'api', role: 'unknown', state: 'working' }],
        edges: [],
      }).success,
    ).toBe(false)
    expect(
      SwarmGraphSnapshotSchema.safeParse({
        nodes: [{ id: 'verifier', role: 'verifier', state: 'working' }],
        edges: [],
      }).success,
    ).toBe(false)
    expect(
      SwarmProjectionSnapshotSchema.safeParse({
        ...validSnapshot,
        members: [{ ...validMember, name: 'verifier', role: 'verifier' }],
      }).success,
    ).toBe(false)

    const withNote = BoardMessagesResponseSchema.parse({
      messages: [parsedMessage],
      head: 4,
      tail_from_seq: 4,
      trimmed: false,
      note: null,
    })
    expect(withNote.note).toBeNull()
    const withoutNote = BoardMessagesResponseSchema.parse({
      messages: [parsedMessage],
      head: 4,
      tail_from_seq: 4,
      trimmed: false,
    })
    expect(Object.hasOwn(withoutNote, 'note')).toBe(false)

    const okOverview = BoardOverviewResponseSchema.parse({
      ok: true,
      view: null,
      head: 4,
    })
    expect(okOverview).toEqual({ ok: true, view: null, head: 4 })
    const errOverview = BoardOverviewResponseSchema.parse({
      ok: false,
      error: 'Invalid view.json',
      view: null,
      head: 4,
    })
    expect(errOverview).toEqual({
      ok: false,
      error: 'Invalid view.json',
      view: null,
      head: 4,
    })
    expect(BoardOverviewResponseSchema.safeParse({ ok: false, view: null, head: 4 }).success).toBe(
      false,
    )

    expect(SwarmSseFrameSchema.safeParse({ event: 'snapshot', data: validSnapshot }).success).toBe(
      true,
    )
    expect(SwarmSseFrameSchema.safeParse({ event: 'message', data: validMessage }).success).toBe(
      true,
    )
    expect(SwarmSseFrameSchema.safeParse({ event: 'ping', data: {} }).success).toBe(false)

    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'snapshot',
        swarmId: 'swarm-1',
        data: validSnapshot,
      }).success,
    ).toBe(true)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'message',
        swarmId: 'swarm-1',
        data: validMessage,
      }).success,
    ).toBe(true)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'message',
        swarmId: '',
        data: validMessage,
      }).success,
    ).toBe(false)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'message',
        data: validMessage,
      }).success,
    ).toBe(false)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'ping',
        swarmId: 'swarm-1',
        data: {},
      }).success,
    ).toBe(false)

    expect(
      SwarmStateEventRecordSchema.safeParse({
        type: 'plugin:agy-swarm/state',
        seq: 12,
        data: validSnapshot,
      }).success,
    ).toBe(true)
    expect(
      SwarmStateEventRecordSchema.safeParse({
        type: 'user/message',
        data: validSnapshot,
      }).success,
    ).toBe(false)
    expect(SwarmOverviewViewSchema.safeParse({ version: 2 }).success).toBe(false)

    for (const mode of SWARM_WORKSPACE_MODES) {
      expect(
        WorkspaceDescriptorSchema.parse({ kind: mode, path: '/tmp/ws', owned: mode !== 'inherit' })
          .kind,
      ).toBe(mode)
    }
    expect(
      WorkspaceDescriptorSchema.safeParse({ kind: 'isolated', path: '/tmp/ws', owned: true })
        .success,
    ).toBe(false)
  })

  it('derives role capabilities and effective role consistently across name and role', () => {
    expect(SWARM_TOOL_NAMES).toEqual([
      'swarm',
      'post_message',
      'read_board',
      'swarm_wait',
      'stage_artifact',
    ])
    expect(SWARM_ACTION_NAMES).toEqual([
      'status',
      'models',
      'add',
      'model',
      'kill',
      'title',
      'interrupt',
      'resume',
      'channel',
      'task',
      'monitor',
      'retire',
    ])
    expect(SWARM_CHANNEL_OPS).toEqual(['create', 'archive', 'subscribe', 'unsubscribe', 'list'])
    expect(SWARM_WORKSPACE_MODES).toEqual(['inherit', 'share', 'branch'])
    expectTypeOf<SwarmActionName>().toEqualTypeOf<
      | 'status'
      | 'models'
      | 'add'
      | 'model'
      | 'kill'
      | 'title'
      | 'interrupt'
      | 'resume'
      | 'channel'
      | 'task'
      | 'monitor'
      | 'retire'
    >()
    expectTypeOf<SwarmChannelOp>().toEqualTypeOf<
      'create' | 'archive' | 'subscribe' | 'unsubscribe' | 'list'
    >()
    expect(ROLE_CAPABILITIES.coordinator.coalescesWakes).toBe(true)
    expect(ROLE_CAPABILITIES.narrator.canPostMessage).toBe(false)
    expect(ROLE_CAPABILITIES.narrator.wakeableAfterFinish).toBe(true)
    expect(ROLE_CAPABILITIES.monitor.stoppedOnFinish).toBe(true)
    expect(ROLE_CAPABILITIES.monitor.canSwitchOwnModel).toBe(true)
    expect(ROLE_CAPABILITIES.monitor.canSwitchManagedModels).toBe(false)
    expect(ROLE_CAPABILITIES.narrator.canSwitchOwnModel).toBe(true)
    expect(ROLE_CAPABILITIES.narrator.canSwitchManagedModels).toBe(false)
    expect(ROLE_CAPABILITIES.worker.canSwitchOwnModel).toBe(true)
    expect(ROLE_CAPABILITIES.worker.canSwitchManagedModels).toBe(true)
    expect(ROLE_CAPABILITIES.coordinator.canSwitchOwnModel).toBe(true)
    expect(ROLE_CAPABILITIES.coordinator.canSwitchManagedModels).toBe(true)

    expect(
      canSwitchMemberModel(
        { name: 'coordinator', role: 'coordinator' },
        { name: 'worker-1', added_by: 'coordinator' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'worker-1', role: 'worker' },
        { name: 'worker-1', added_by: 'coordinator' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'worker-1', role: 'worker' },
        { name: 'helper-1', added_by: 'worker-1' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'worker-1', role: 'worker' },
        { name: 'worker-2', added_by: 'coordinator' },
      ),
    ).toBe(false)
    expect(
      canSwitchMemberModel(
        { name: 'monitor', role: 'monitor' },
        { name: 'monitor', added_by: 'coordinator' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'monitor', role: 'monitor' },
        { name: 'worker-1', added_by: 'monitor' },
      ),
    ).toBe(false)
    expect(
      canSwitchMemberModel(
        { name: 'narrator', role: 'narrator' },
        { name: 'narrator', added_by: 'coordinator' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'narrator', role: 'narrator' },
        { name: 'worker-1', added_by: 'narrator' },
      ),
    ).toBe(false)

    expect(resolveEffectiveRole({ name: 'narrator', role: 'worker' })).toBe('narrator')
    expect(resolveEffectiveRole({ name: 'narrator-2', role: 'worker' })).toBe('narrator')
    expect(resolveEffectiveRole({ name: 'monitor-1', role: 'worker' })).toBe('monitor')
    expect(resolveEffectiveRole({ name: 'coordinator', role: 'coordinator' })).toBe('coordinator')
    expect(resolveEffectiveRole({ name: 'verifier', role: 'worker' })).toBe('worker')
    expect(resolveEffectiveRole({ name: 'verifier-2', role: 'worker' })).toBe('worker')
    expect(
      resolveEffectiveRole({ name: 'reviewer', role: 'verifier' as unknown as SwarmMemberRole }),
    ).toBe('worker')

    expect(isVerifierName('verifier')).toBe(true)
    expect(isVerifierName('verifier-1')).toBe(true)
    expect(isVerifierName('verifier-12')).toBe(true)
    expect(isVerifierName('verifier-foo')).toBe(false)
    expect(isVerifierName('alpha-verifier')).toBe(false)
    expect(isVerifierName('verifier2')).toBe(false)
    expect(isVerifierName('reviewer')).toBe(false)

    expect(parseCanonicalMemberRole('coordinator')).toBe('coordinator')
    expect(parseCanonicalMemberRole('worker')).toBe('worker')
    expect(parseCanonicalMemberRole('monitor')).toBe('monitor')
    expect(parseCanonicalMemberRole('narrator')).toBe('narrator')
    expect(() => parseCanonicalMemberRole('verifier')).toThrow(/invalid swarm member role/i)
    expect(() => parseCanonicalMemberRole('admin')).toThrow(/invalid swarm member role/i)
    expect(normalizeLegacyMemberRole('verifier')).toBe('worker')
    expect(normalizeLegacyMemberRole(undefined)).toBe('worker')
    expect(normalizeLegacyMemberRole('monitor')).toBe('monitor')
    expect(() => normalizeLegacyMemberRole('admin')).toThrow(/invalid swarm member role/i)

    expect(isNarratorMember({ name: 'narrator', role: 'worker' })).toBe(true)
    expect(isCoordinatorMember({ name: 'coordinator', role: 'coordinator' })).toBe(true)
    expect(isCoordinatorMember({ name: 'alpha', role: 'worker' })).toBe(false)
    expect(isCoordinatorMember(null)).toBe(false)
    expect(isAuxiliaryMember({ name: 'monitor', role: 'worker' })).toBe(true)
    expect(isAuxiliaryMember({ name: 'alpha', role: 'worker' })).toBe(false)
    expect(getRoleCapabilities({ name: 'narrator', role: 'worker' }).canPostMessage).toBe(false)
    expect(normalizeMemberStatus('working')).toBe('working')
    expect(normalizeMemberStatus('inactive')).toBe('waiting')
    expect(normalizeMemberStatus('failed')).toBe('waiting')
    expect(normalizeMemberStatus('unknown')).toBe('starting')
    expect(isLegacyInactiveStatus('inactive')).toBe(true)
    expect(isLegacyInactiveStatus('failed')).toBe(true)
    expect(isLegacyInactiveStatus('waiting')).toBe(false)

    const primaryWs = { kind: 'share' as const, path: '/tmp/ws1', owned: true }
    const secondaryWs = { kind: 'branch' as const, path: '/tmp/ws2', owned: true }
    expect(
      memberWorkspacesOf({ workspace: primaryWs, workspaces: [primaryWs, secondaryWs] }),
    ).toEqual([primaryWs, secondaryWs])
    expect(memberWorkspacesOf({ workspace: primaryWs, workspaces: [] })).toEqual([primaryWs])
    expect(memberWorkspacesOf({ workspace: null })).toEqual([])
  })

  it('computes coherent lifecycle transitions, terminal killed guard, and wake decisions', () => {
    const baseMember: SwarmMemberRecord = {
      name: 'alpha',
      role: 'worker',
      conversation_id: 'conv-alpha',
      model: 'mock-fast',
      desired_state: '',
      desired_model: 'mock-fast',
      applied_model: 'mock-fast',
      phase: 'starting',
      wake_mode: 'mentions',
      wait_since: 0,
      last_read_seq: 1,
      last_nudged_seq: 0,
      last_park_blocked_seq: 0,
      killed: false,
      added_by: 'coordinator',
      channels: [],
      status: 'starting',
      paused: false,
      finished: false,
      fork_of: null,
      workspace: null,
      boardToolsUnlocked: true,
      step_count: 0,
      created_at: '2026-12-10T00:00:00.000Z',
      updated_at: '2026-12-10T00:00:00.000Z',
    }

    expect(normalizeMemberPhase('paused')).toBe('paused')
    expect(normalizeMemberPhase('unknown-legacy')).toBe('starting')

    const blockedPark = applyMemberLifecycleTransition(
      { ...baseMember, status: 'working', phase: 'running', wake_mode: 'working' },
      { type: 'block_park' },
    )
    expect(blockedPark.patch).toEqual({
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
    })

    const parked = applyMemberLifecycleTransition(baseMember, {
      type: 'park',
      since: 3,
      mentionsOnly: true,
    })
    expect(parked.patch).toEqual({
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 3,
      paused: false,
    })
    const parkedMember: SwarmMemberRecord = { ...baseMember, ...parked.patch }
    expect(deriveMemberState(parkedMember)).toBe('waiting')
    expect(formatMemberParkedOn(parkedMember)).toBe('mentions after #3')

    const paused = applyMemberLifecycleTransition(parkedMember, {
      type: 'set_paused',
      paused: true,
      waitSince: 4,
    })
    expect(paused.patch.phase).toBe('paused')
    expect(paused.patch.paused).toBe(true)
    const pausedMember: SwarmMemberRecord = { ...parkedMember, ...paused.patch }

    const pausedConcernsArgs: boolean[] = []
    expect(
      evaluateMemberPostWake(
        pausedMember,
        false,
        { seq: 5, agent: 'coordinator', text: 'control', control: { op: 'create' } },
        {
          concernsMember: () => true,
        },
      ),
    ).toEqual({ action: 'ignore' })

    expect(
      evaluateMemberPostWake(
        pausedMember,
        false,
        { seq: 6, agent: 'alpha', text: 'self post' },
        {
          concernsMember: () => true,
        },
      ),
    ).toEqual({ action: 'self_read', seq: 6 })

    expect(
      evaluateMemberPostWake(
        pausedMember,
        false,
        { seq: 7, agent: 'coordinator', text: 'foreign unaddressed post' },
        {
          concernsMember: (mentionsOnly) => {
            pausedConcernsArgs.push(mentionsOnly)
            return false
          },
        },
      ),
    ).toEqual({ action: 'ignore' })

    expect(
      evaluateMemberPostWake(
        pausedMember,
        false,
        { seq: 8, agent: 'coordinator', text: '@alpha cross-channel ping' },
        {
          concernsMember: (mentionsOnly) => {
            pausedConcernsArgs.push(mentionsOnly)
            return true
          },
        },
      ),
    ).toEqual({ action: 'schedule_wake', reason: 'board_moved', triggerSeq: 8 })
    expect(pausedConcernsArgs).toEqual([false, false])

    const coord: SwarmMemberRecord = {
      ...baseMember,
      name: 'coordinator',
      role: 'coordinator',
      boardToolsUnlocked: false,
      board_tools_unlock_pending: true,
    }
    const unlocked = applyMemberLifecycleTransition(coord, { type: 'start_turn' })
    expect(unlocked.unlockedBoardTools).toBe(true)
    expect(unlocked.patch.boardToolsUnlocked).toBe(true)
    expect(unlocked.patch.board_tools_unlock_pending).toBe(false)
    expect(unlocked.patch.phase).toBe('running')

    const directUnlock = applyMemberLifecycleTransition(
      { ...coord, boardToolsUnlocked: false, board_tools_unlock_pending: true },
      { type: 'unlock_board_tools' },
    )
    expect(directUnlock.unlockedBoardTools).toBe(true)
    expect(directUnlock.patch).toEqual({
      boardToolsUnlocked: true,
      board_tools_unlock_pending: false,
    })

    const alreadyUnlocked = applyMemberLifecycleTransition(
      { ...coord, boardToolsUnlocked: true, board_tools_unlock_pending: true },
      { type: 'start_turn' },
    )
    expect(alreadyUnlocked.unlockedBoardTools).toBe(false)
    expect(alreadyUnlocked.patch.board_tools_unlock_pending).toBe(false)

    const finished = applyMemberLifecycleTransition(coord, { type: 'finish', waitSince: 9 })
    expect(finished.patch.phase).toBe('done')
    expect(finished.patch.finished).toBe(true)

    const reopened = applyMemberLifecycleTransition(
      { ...coord, ...finished.patch },
      { type: 'reopen', model: 'mock-backup' },
    )
    expect(reopened.patch.phase).toBe('running')
    expect(reopened.patch.finished).toBe(false)
    expect(reopened.patch.model).toBe('mock-backup')

    const killed = applyMemberLifecycleTransition(baseMember, { type: 'kill' })
    expect(killed.patch.phase).toBe('killed')
    expect(() =>
      applyMemberLifecycleTransition({ ...baseMember, ...killed.patch }, { type: 'wake' }),
    ).toThrow(/killed/)

    const narratorByName: SwarmMemberRecord = {
      ...baseMember,
      name: 'narrator',
      role: 'worker',
    }
    expect(isMemberWakeBlocked(narratorByName, true)).toBe(false)
    expect(isMemberWakeBlocked(baseMember, true)).toBe(true)

    expect(isMemberStarting(baseMember)).toBe(true)
    expect(deriveForkSourceState(baseMember)).toBe('active')
    expect(isMemberStarting(parkedMember)).toBe(false)
    expect(deriveForkSourceState(parkedMember)).toBe('active')
    const stoppedMember: SwarmMemberRecord = { ...baseMember, status: 'stopped', phase: 'stopped' }
    expect(isMemberStarting(stoppedMember)).toBe(false)
    expect(deriveForkSourceState(stoppedMember)).toBe('stopped')
    const killedMember: SwarmMemberRecord = { ...baseMember, ...killed.patch }
    expect(isMemberStarting(killedMember)).toBe(false)
    expect(deriveForkSourceState(killedMember)).toBe('killed')
    expectTypeOf<ForkSourceState>().toEqualTypeOf<'active' | 'stopped' | 'killed'>()
    expectTypeOf<ForkNoticeOptions>().not.toBeNever()
  })

  it('exports the 200-byte silent-user wait reminder, marker, and head-hook notice text', () => {
    const expectedReminder =
      '[swarm] swarm_wait ends the turn without sending a visible reply to the user. Answer the user directly and end your turn without calling swarm_wait — ending your turn already parks you on the board.'
    expect(SWARM_SILENT_USER_WAIT_REMINDER).toBe(expectedReminder)
    expect(Buffer.byteLength(SWARM_SILENT_USER_WAIT_REMINDER, 'utf8')).toBe(200)
    expect(SWARM_SILENT_USER_WAIT_REMINDER_MARKER).toBe('swarm_silent_user_wait_reminder')

    expect(buildHeadHookNotice(0, 0)).toBe(
      '[board] nothing has been posted yet. Wait for messages rather than looping.',
    )
    expect(buildHeadHookNotice(5, 2)).toBe(
      '[board] the latest message is #5 (you have read up to #2). Read anything you have missed, and wait for messages when you have nothing left to do.',
    )
  })

  it('formats non-empty recovery buckets and empty-worker notices cleanly for restart recovery', () => {
    const full = buildRestartRecoveryNotice({
      head: 17,
      lastReadSeq: 12,
      interrupted: ['visuals', 'ui'],
      paused: ['budget'],
      waiting: ['engine', 'ai'],
      live: ['qa'],
      hasStoppedWorkers: true,
    })
    expect(full).toBe(
      '[board] swarm restored after host restart; swarm tools (swarm, read_board, post_message, swarm_wait) are active and the latest message is #17 (read up to #12). Interrupted mid-turn (now stopped): @visuals, @ui. Previously quota-paused (now stopped): @budget. Previously waiting (now stopped): @engine, @ai. Still live and re-attached: @qa. Stopped workers will not resume automatically; inspect read_board or swarm status as needed and @mention specific workers to revive them.',
    )

    const empty = buildRestartRecoveryNotice({
      head: 0,
      lastReadSeq: 0,
      interrupted: [],
      paused: [],
      waiting: [],
      live: [],
    })
    expect(empty).toBe(
      '[board] swarm restored after host restart; swarm tools (swarm, read_board, post_message, swarm_wait) are active and the latest message is #0 (read up to #0).',
    )

    const stoppedFallback = buildRestartRecoveryNotice({
      head: 4,
      lastReadSeq: 4,
      interrupted: [],
      paused: [],
      waiting: [],
      live: [],
      hasStoppedWorkers: true,
    })
    expect(stoppedFallback).toContain('Stopped workers will not resume automatically')

    const locked = buildRestartRecoveryNotice({
      head: 0,
      lastReadSeq: 0,
      interrupted: [],
      paused: [],
      waiting: [],
      live: [],
      boardToolsUnlocked: false,
    })
    expect(locked).toBe(
      '[board] swarm restored after host restart; swarm tool (swarm) is active and the latest message is #0 (read up to #0).',
    )
    expect(locked).not.toContain('read_board')
    expect(locked).not.toContain('post_message')
    expect(locked).not.toContain('swarm_wait')
    expectTypeOf<RestartRecoveryNoticeOptions>().not.toBeNever()
  })

  it('normalizes and preserves workstreams[].owners while omitting absent or empty owners', () => {
    const parsed = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 4,
      updated_at: '2026-12-10T07:42:12Z',
      headline: 'Workstreams with owners',
      phase: { label: 'Build', index: 1, total: 2 },
      workstreams: [
        {
          id: 'ws-normalized',
          state: 'active',
          owners: ['  @Alice ', 'alice', ' @Bob', '', '   ', '@', 'bob ', '@@KeepSecondAt'],
          short: { title: 'Normalized owners', line: 'Deduplicated and trimmed' },
          refs: ['#1'],
        },
        {
          id: 'ws-empty-owners',
          state: 'queued',
          owners: ['', '   ', '@'],
          short: { title: 'Empty owners', line: 'Omitted after normalization' },
          refs: ['#2'],
        },
        {
          id: 'ws-legacy',
          state: 'done',
          short: { title: 'Legacy workstream', line: 'No owners property' },
          refs: ['#3'],
        },
      ],
    })

    const normalizedWs = parsed.workstreams[0]!
    expect(normalizedWs.owners).toEqual(['Alice', 'Bob', '@KeepSecondAt'])

    const emptyOwnersWs = parsed.workstreams[1]!
    expect('owners' in emptyOwnersWs).toBe(false)
    expect(emptyOwnersWs.owners).toBeUndefined()

    const legacyWs = parsed.workstreams[2]!
    expect('owners' in legacyWs).toBe(false)
    expect(legacyWs.owners).toBeUndefined()
  })

  it('accepts stopped as a valid workstream state and rejects unknown states', () => {
    const parsed = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 45,
      updated_at: '2026-12-19T12:38:06.698Z',
      headline: 'Swarm cancelled after reopen',
      phase: { label: 'Done', index: 2, total: 2 },
      workstreams: [
        {
          id: 'ws-stopped',
          state: 'stopped',
          owners: ['verifier'],
          short: { title: 'Verifier', line: 'Stopped on cancel' },
          refs: ['#40'],
        },
      ],
    })
    expect(parsed.workstreams[0]?.state).toBe('stopped')
    expect(() =>
      parseSwarmOverviewView({
        version: 1,
        as_of_seq: 1,
        updated_at: '2026-12-19T12:38:06.698Z',
        headline: 'Invalid workstream state',
        phase: { label: 'Build', index: 1, total: 2 },
        workstreams: [
          {
            id: 'ws-invalid',
            state: 'cancelled',
            short: { title: 'Bad', line: 'Unknown state' },
            refs: ['#1'],
          },
        ],
      }),
    ).toThrow()
  })

  it('scopes canSuggestPrompt to coordinator and validates/sanitizes prompt_suggestion wire snapshots', () => {
    expect(SWARM_PROMPT_SUGGESTION_MAX_CHARS).toBe(240)
    expect(ROLE_CAPABILITIES.coordinator.canSuggestPrompt).toBe(true)
    expect(ROLE_CAPABILITIES.worker.canSuggestPrompt).toBe(false)
    expect(ROLE_CAPABILITIES.monitor.canSuggestPrompt).toBe(false)
    expect(ROLE_CAPABILITIES.narrator.canSuggestPrompt).toBe(false)

    expect(canSuggestPrompt({ name: 'coordinator', role: 'coordinator' })).toBe(true)
    expect(canSuggestPrompt({ name: 'alpha', role: 'worker' })).toBe(false)
    expect(canSuggestPrompt({ name: 'monitor', role: 'monitor' })).toBe(false)
    expect(canSuggestPrompt({ name: 'narrator', role: 'narrator' })).toBe(false)
    expect(canSuggestPrompt({ name: 'narrator', role: 'worker' })).toBe(false)
    expect(canSuggestPrompt(null)).toBe(false)
    expect(canSuggestPrompt(undefined)).toBe(false)

    expect(normalizePromptSuggestionText('  Ask   @api\nabout\tstatus  ')).toBe(
      'Ask @api about status',
    )
    expect(normalizePromptSuggestionText('   \n\t  ')).toBeUndefined()
    expect(normalizePromptSuggestionText(null)).toBeUndefined()
    expect(normalizePromptSuggestionText('x'.repeat(280))).toBe('x'.repeat(240))

    const normalizedView: SwarmPromptSuggestionView = SwarmPromptSuggestionViewSchema.parse({
      text: '  Review\n\t@api   patch  ',
      seq: 7,
    })
    expect(normalizedView).toEqual({ text: 'Review @api patch', seq: 7 })
    expect(Object.hasOwn(normalizedView, 'updatedAt')).toBe(false)

    const datedView: SwarmPromptSuggestionView = SwarmPromptSuggestionViewSchema.parse({
      text: 'Check stage preview',
      seq: 7,
      updatedAt: '2026-12-18T09:34:14.000Z',
    })
    expect(datedView).toEqual({
      text: 'Check stage preview',
      seq: 7,
      updatedAt: '2026-12-18T09:34:14.000Z',
    })
    expect(
      SwarmPromptSuggestionViewSchema.safeParse({ text: 'ok', seq: 1, updatedAt: '' }).success,
    ).toBe(false)
    expect(SwarmPromptSuggestionViewSchema.safeParse({ text: '  \n ', seq: 1 }).success).toBe(false)
    expect(SwarmPromptSuggestionViewSchema.safeParse({ text: 'ok', seq: -1 }).success).toBe(false)
    expect(SwarmPromptSuggestionViewSchema.safeParse({ text: 'ok', seq: 1.5 }).success).toBe(false)

    const overviewWithPrompt = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 9,
      updated_at: '2026-12-18T09:34:14.000Z',
      headline: 'Overview with suggestion',
      phase: { label: 'Build', index: 1, total: 2 },
      suggested_prompt: `  Ask   @api\nabout   ${'b'.repeat(260)}  `,
    })
    expect(overviewWithPrompt.suggested_prompt).toBe(`Ask @api about ${'b'.repeat(225)}`)

    const overviewWithBlankPrompt = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 9,
      updated_at: '2026-12-18T09:34:14.000Z',
      headline: 'Overview with blank suggestion',
      phase: { label: 'Build', index: 1, total: 2 },
      suggested_prompt: '  \n\t  ',
    })
    expect(Object.hasOwn(overviewWithBlankPrompt, 'suggested_prompt')).toBe(false)
    expect(overviewWithBlankPrompt.suggested_prompt).toBeUndefined()

    const overviewWithoutPrompt = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 9,
      updated_at: '2026-12-18T09:34:14.000Z',
      headline: 'Historical overview',
      phase: { label: 'Build', index: 1, total: 2 },
    })
    expect(Object.hasOwn(overviewWithoutPrompt, 'suggested_prompt')).toBe(false)

    const baseSnapshot = {
      swarmId: 'swarm-ps',
      title: 'Suggestions',
      head: 5,
      finished: false,
      counts: { members: 1, live: 1, waiting: 1, working: 0, killed: 0 },
      members: [],
      channels: [],
    }
    const historical = SwarmProjectionSnapshotSchema.parse(baseSnapshot)
    expect(Object.hasOwn(historical, 'prompt_suggestion')).toBe(false)

    const nullable = SwarmProjectionSnapshotSchema.parse({
      ...baseSnapshot,
      prompt_suggestion: null,
    })
    expect(nullable.prompt_suggestion).toBeNull()

    const withSuggestion = SwarmProjectionSnapshotSchema.parse({
      ...baseSnapshot,
      prompt_suggestion: { text: `  Check\n${'a'.repeat(260)}`, seq: 5 },
    })
    expect(withSuggestion.prompt_suggestion).toEqual({
      text: `Check ${'a'.repeat(234)}`,
      seq: 5,
    })
  })

  it('validates stage artifact schemas, loopback URLs, relative paths, canonical dedupe keys, and role permissions', () => {
    expect(STAGE_ARTIFACT_KINDS).toEqual([
      'image',
      'svg',
      'audio',
      'video',
      'model3d',
      'html',
      'localhost',
      'pdf',
      'markdown',
      'data',
      'mermaid',
    ])
    expectTypeOf<StageArtifactKind>().toEqualTypeOf<
      | 'image'
      | 'svg'
      | 'audio'
      | 'video'
      | 'model3d'
      | 'html'
      | 'localhost'
      | 'pdf'
      | 'markdown'
      | 'data'
      | 'mermaid'
    >()

    expect(ROLE_CAPABILITIES.coordinator.canStageArtifact).toBe(true)
    expect(ROLE_CAPABILITIES.worker.canStageArtifact).toBe(true)
    expect(ROLE_CAPABILITIES.monitor.canStageArtifact).toBe(false)
    expect(ROLE_CAPABILITIES.narrator.canStageArtifact).toBe(false)
    expect(canStageArtifact({ name: 'coordinator', role: 'coordinator' })).toBe(true)
    expect(canStageArtifact({ name: 'alpha', role: 'worker' })).toBe(true)
    expect(canStageArtifact({ name: 'monitor', role: 'worker' })).toBe(false)
    expect(canStageArtifact({ name: 'narrator-1', role: 'worker' })).toBe(false)
    expect(canStageArtifact(null)).toBe(false)

    expect(isAllowedStageLoopbackUrl('http://localhost:5173')).toBe(true)
    expect(isAllowedStageLoopbackUrl('http://127.0.0.1:8080/preview?x=1')).toBe(true)
    expect(isAllowedStageLoopbackUrl('http://[::1]:3000/app')).toBe(true)
    expect(normalizeStageLoopbackUrl('  HTTP://LOCALHOST:5173/  ')).toBe('http://localhost:5173')
    expect(normalizeStageLoopbackUrl('http://127.0.0.1:4000/demo/')).toBe(
      'http://127.0.0.1:4000/demo/',
    )
    expect(normalizeStageLoopbackUrl('http://[::1]:3000')).toBe('http://[::1]:3000')

    for (const badUrl of [
      '',
      'http://localhost',
      'https://localhost:5173',
      'https://example.com',
      'http://192.168.1.5:5173',
      'http://user@localhost:5173',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'http://localhost:0',
      'http://localhost:99999',
    ]) {
      expect(isAllowedStageLoopbackUrl(badUrl), badUrl).toBe(false)
      expect(() => normalizeStageLoopbackUrl(badUrl)).toThrow()
    }

    expect(normalizeStageRelativePath('./dist\\particle-nebula.html')).toBe(
      'dist/particle-nebula.html',
    )
    for (const badPath of [
      '',
      '../secret.html',
      'dist/../../secret.html',
      '/etc/passwd',
      'C:\\temp\\demo.html',
      '//server/share/demo.html',
      'http://localhost:5173',
      './C:/Windows/win.ini',
      './http://localhost:5173',
      'sub/secret.txt:.png',
      'CON.png',
      'sub/NUL.html',
      'sub/com1.txt',
      'sub/file. ',
      'sub/file.',
      'a\nb.png',
    ]) {
      expect(() => normalizeStageRelativePath(badPath), badPath).toThrow()
    }
    expect(normalizeStageRelativePath('.hidden/app.html')).toBe('.hidden/app.html')

    const reopenedSnapshot = SwarmProjectionSnapshotSchema.parse({
      swarmId: 'swarm-1',
      title: 'Test Swarm',
      head: 9,
      round_start_seq: 6,
      finished: false,
      counts: { members: 1, live: 1, waiting: 0, working: 1, killed: 0 },
      members: [],
      channels: [],
    })
    expect(reopenedSnapshot.round_start_seq).toBe(6)

    expect(inferStageArtifactKind('dist/scene.png')).toBe('image')
    expect(inferStageArtifactKind('icons/orbit.svg')).toBe('svg')
    expect(inferStageArtifactKind('media/synth.wav')).toBe('audio')
    expect(inferStageArtifactKind('media/clip.mp4')).toBe('video')
    expect(inferStageArtifactKind('models/prism.glb')).toBe('model3d')
    expect(inferStageArtifactKind('models/mesh.obj')).toBe('model3d')
    expect(inferStageArtifactKind('models/part.stl')).toBe('model3d')
    expect(inferStageArtifactKind('dist/canvas.html')).toBe('html')
    expect(inferStageArtifactKind('docs/spec.pdf')).toBe('pdf')
    expect(inferStageArtifactKind('docs/report.md')).toBe('markdown')
    expect(inferStageArtifactKind('docs/notes.markdown')).toBe('markdown')
    expect(inferStageArtifactKind('data/metrics.csv')).toBe('data')
    expect(inferStageArtifactKind('data/metrics.tsv')).toBe('data')
    expect(inferStageArtifactKind('data/summary.json')).toBe('data')
    expect(inferStageArtifactKind('diagrams/arch.mmd')).toBe('mermaid')
    expect(inferStageArtifactKind('diagrams/flow.mermaid')).toBe('mermaid')
    expect(inferStageArtifactKind('http://localhost:5173', true)).toBe('localhost')
    expect(inferStageArtifactKind('notes/readme.txt')).toBeNull()

    expect(isPassiveWatchStageKind('image')).toBe(true)
    expect(isPassiveWatchStageKind('model3d')).toBe(true)
    expect(isPassiveWatchStageKind('html')).toBe(true)
    expect(isPassiveWatchStageKind('pdf')).toBe(false)
    expect(isPassiveWatchStageKind('markdown')).toBe(false)
    expect(isPassiveWatchStageKind('data')).toBe(false)
    expect(isPassiveWatchStageKind('mermaid')).toBe(false)
    expect(isPassiveWatchStageKind('localhost')).toBe(false)
    expect(isPassiveWatchStageKind(null)).toBe(false)

    const keyA = createStageArtifactDedupeKey('share:@webgl', './dist/Nebula.html')
    const keyB = createStageArtifactDedupeKey('SHARE:@webgl', 'dist/Nebula.html')
    const keyC = createStageArtifactDedupeKey('share:@other', 'dist/Nebula.html')
    expect(keyA).toBe(keyB)
    expect(keyA).not.toBe(keyC)

    const validArtifact: StageArtifactView = {
      id: 'art-1',
      dedupeKey: keyA,
      member: 'webgl',
      workspaceMode: 'share',
      target: 'dist/Nebula.html',
      title: 'Particle Nebula',
      kind: 'html',
      revision: 2,
      seq: 7,
      updatedAt: '2026-12-18T08:00:00.000Z',
      workspaceReleased: false,
    }
    expect(StageArtifactKindSchema.parse('model3d')).toBe('model3d')
    expect(StageArtifactViewSchema.parse(validArtifact)).toEqual(validArtifact)
    const snapshot: StageSnapshot = {
      swarmId: 'swarm-1',
      head: 7,
      artifacts: [validArtifact],
    }
    expect(StageSnapshotSchema.parse(snapshot)).toEqual(snapshot)
    expect(StageSnapshotSchema.parse({ ...snapshot, stageVersion: 0 }).stageVersion).toBe(0)
    expect(StageSnapshotSchema.parse({ ...snapshot, stageVersion: 5 }).stageVersion).toBe(5)
    expect(StageSnapshotSchema.safeParse({ ...snapshot, stageVersion: -1 }).success).toBe(false)
    expect(StageSnapshotSchema.safeParse({ ...snapshot, stageVersion: 1.5 }).success).toBe(false)
    expect(SwarmSseFrameSchema.safeParse({ event: 'stage', data: snapshot }).success).toBe(true)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'stage',
        swarmId: 'swarm-1',
        data: snapshot,
      }).success,
    ).toBe(true)
    expect(StageArtifactViewSchema.safeParse({ ...validArtifact, kind: 'unknown' }).success).toBe(
      false,
    )
    const explicitMissingArtifact: StageArtifactView = {
      ...validArtifact,
      source: 'refresh',
      explicit: true,
      fileMissing: true,
    }
    expect(StageArtifactViewSchema.parse(explicitMissingArtifact)).toEqual(explicitMissingArtifact)
    expect(StageArtifactViewSchema.safeParse({ ...validArtifact, explicit: 'yes' }).success).toBe(
      false,
    )
    expect(StageArtifactViewSchema.safeParse({ ...validArtifact, fileMissing: 1 }).success).toBe(
      false,
    )
    expect(isExplicitStageArtifact({ explicit: true, source: 'refresh' })).toBe(true)
    expect(isExplicitStageArtifact({ explicit: true, source: 'discovery' })).toBe(true)
    expect(isExplicitStageArtifact({ explicit: false, source: 'publish' })).toBe(false)
    expect(isExplicitStageArtifact({ source: 'publish' })).toBe(true)
    expect(isExplicitStageArtifact({ source: 'refresh' })).toBe(false)
    expect(isExplicitStageArtifact({ source: 'discovery' })).toBe(false)
    expect(isExplicitStageArtifact({})).toBe(false)

    expect(isPassiveIgnoredStageTarget('SwarmBeat-Case/Bow/.capture/review.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('.hidden.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/reference/mood.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/Downloads/input.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/tmp/scratch.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/stage_v1_tmp/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/stage-tmp/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/cache/a.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/caches/a.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/scratch/a.webp')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/ocr_cache/a.webp')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/img-cache/a.png')).toBe(true)
    expect(
      isPassiveIgnoredStageTarget('参考小说/原文摘存/截图缓存/上朝第一天吃瓜/第005章_12.webp'),
    ).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/图片缓存/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/缓存/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/临时/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/临时截图/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/草稿临时/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/截图缓存', true)).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/stage_placeholder_shots/001.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/renders/stage_corrupt_after.html')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/stage_placeholder_shots', true)).toBe(true)
    expect(isPassiveIgnoredStageTarget('缓存架构设计/arch.png')).toBe(false)
    expect(isPassiveIgnoredStageTarget('deliverables/final.png')).toBe(false)
    expect(isPassiveIgnoredStageTarget('renders/hero.webp')).toBe(false)
    expect(isPassiveIgnoredStageTarget('studio/previews/collector/before_after.png')).toBe(false)
    expect(isPassiveIgnoredStageTarget('studio/exports/CollectorStage.html')).toBe(false)
  })
})
