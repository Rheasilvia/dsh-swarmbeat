import { describe, expect, expectTypeOf, it } from 'vitest'
import * as sharedModule from '@shared'
import {
  addressesChannel,
  addressesMember,
  canSuggestPrompt,
  isMonitorName,
  isNarratorName,
  isSwarmRegisteredCommand,
  isSwarmSettingsInvocation,
  isValidChannelName,
  isValidMemberName,
  matchGroupMembers,
  NATIVE_MEMBER_KEYS,
  normalizePromptSuggestionText,
  parseMentions,
  parseSwarmOverviewView,
  ROLE_CAPABILITIES,
  seesAllChannels,
  stripCode,
  SWARM_ACTION_NAMES,
  SWARM_CHANNEL_OPS,
  SWARM_DEFAULT_PAGE_BYTES,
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
  SWARM_TOOL_NAMES,
  SWARM_TOPIC_MAX_BYTES,
  SWARM_WORKSPACE_MODES,
  SwarmProjectionSnapshotSchema,
  SwarmPromptSuggestionViewSchema,
  type NativeMemberRecord,
  type SwarmActionName,
  type SwarmChannelOp,
  type SwarmDisplayCommand,
  type SwarmMemberRole,
  type SwarmPromptSuggestionView,
  type SwarmRegisteredCommand,
  type SwarmWorkspaceMode,
  isSafeSwarmId,
} from '@shared'

describe('protocol package', () => {
  it('publishes the board byte limits and worker capacity defaults', () => {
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
    })
    expect(SWARM_TOPIC_MAX_BYTES).toBe(1024)
  })

  it('describes settings without reporting swarm activation', () => {
    expect(SWARM_SETTINGS_SUBCOMMAND).toBe('settings')
    expect(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE.trim().length).toBeGreaterThan(0)
    expect(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE).toContain('cordis.patch.yml')
    expect(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE).not.toContain('SwarmBeat activated.')
    expect(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE).not.toMatch(/^Swarm session "/)
  })

  it('recognizes settings only as the entire argument of the primary command', () => {
    expect(isSwarmSettingsInvocation('swarmit', 'settings')).toBe(true)
    expect(isSwarmSettingsInvocation('swarmit', '  SETTINGS \n')).toBe(true)
    expect(isSwarmSettingsInvocation('swarmit', '')).toBe(false)
    expect(isSwarmSettingsInvocation('swarmit', 'settings page is broken')).toBe(false)
    expect(isSwarmSettingsInvocation('swarmit', 'settings extra')).toBe(false)
    expect(isSwarmSettingsInvocation('beat', 'settings')).toBe(false)
    expect(isSwarmSettingsInvocation('agy-swarm', 'settings')).toBe(false)
  })

  it('exports the native member roles, states and workspace modes', () => {
    expect(SWARM_MEMBER_ROLES).toEqual(['coordinator', 'worker', 'monitor', 'narrator'])
    expect(SWARM_MEMBER_STATES).toEqual(['working', 'waiting', 'stopped', 'killed'])
    expect(SWARM_WORKSPACE_MODES).toEqual(['inherit', 'share', 'branch'])
    expectTypeOf<SwarmMemberRole>().toEqualTypeOf<
      'coordinator' | 'worker' | 'monitor' | 'narrator'
    >()
    expectTypeOf<SwarmWorkspaceMode>().toEqualTypeOf<'inherit' | 'share' | 'branch'>()
  })

  it('registers only swarmit and retains agy-swarm for historical display', () => {
    expect(SWARM_PRIMARY_COMMAND).toBe('swarmit')
    expect(SWARM_REGISTERED_COMMANDS).toEqual(['swarmit'])
    expect(SWARM_DISPLAY_COMMANDS).toEqual(['swarmit', 'agy-swarm'])
    expect(isSwarmRegisteredCommand('swarmit')).toBe(true)
    expect(isSwarmRegisteredCommand('beat')).toBe(false)
    expect(isSwarmRegisteredCommand('agy-swarm')).toBe(false)
    expect(isSwarmRegisteredCommand(undefined)).toBe(false)
    expectTypeOf<SwarmRegisteredCommand>().toEqualTypeOf<'swarmit'>()
    expectTypeOf<SwarmDisplayCommand>().toEqualTypeOf<'swarmit' | 'agy-swarm'>()
  })

  it('exposes exactly the native record fields and omits retired helpers', () => {
    expect(NATIVE_MEMBER_KEYS).toHaveLength(15)
    expectTypeOf<keyof NativeMemberRecord>().toEqualTypeOf<(typeof NATIVE_MEMBER_KEYS)[number]>()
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
      'SWARM_DEPRECATED_COMMAND',
      'SWARM_PROTOCOL_VERSION',
      'getSwarmProtocolDescriptor',
      'normalizeDshSubagentName',
    ]
    for (const key of prunedExports) {
      expect(key in sharedModule).toBe(false)
    }
  })

  it.each([
    ['reserved devices', ['CON', 'aux', 'Lpt9', 'COM1']],
    ['disguised devices', ['con.json', 'cOm9.dev.log', 'NUL.md']],
    ['path components', ['.', '..', 'a/b', 'a\\b', 'team.']],
    ['invalid whitespace', ['', ' team', 'team ', 'a b']],
  ] as const)('rejects %s in board IDs', (_category, ids) => {
    for (const id of ids) expect(isSafeSwarmId(id), id).toBe(false)
  })

  it('accepts portable IDs just outside the reserved device names', () => {
    for (const id of ['COM10', 'LPT0', 'team_1.v2-a', 'context']) {
      expect(isSafeSwarmId(id), id).toBe(true)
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

  it('reserves only plain and bracketed mention or name placeholders', () => {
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
  })

  it('addresses groups only by positive member numbers without leading zeros', () => {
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

  it('rejects reserved member names while allowing ordinary handles', () => {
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
  })

  it('resolves double dashes in literal and group mentions', () => {
    const doubleDashParsed = parseMentions('@api--v2 @pool--a please sync', {
      roster: ['api--v2', 'pool--a-1', 'pool--a-2'],
    })
    expect(doubleDashParsed.names).toEqual(['api--v2', 'pool--a'])
    expect(addressesMember(doubleDashParsed, { name: 'api--v2' })).toBe(true)
    expect(addressesMember(doubleDashParsed, { name: 'pool--a-2' })).toBe(true)
  })

  it('applies channel naming rules independently of member names', () => {
    expect(isValidChannelName('main')).toBe(false)
    expect(isValidChannelName('all')).toBe(false)
    expect(isValidChannelName('here')).toBe(false)
    expect(isValidChannelName('parser')).toBe(true)
    expect(isValidChannelName('parser-1')).toBe(true)
    expect(isValidChannelName('1-bad')).toBe(false)
    expect(isValidChannelName('bad_name')).toBe(false)
  })

  it('addresses coordinators, monitors, narrators and subscribed workers by channel', () => {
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

  it('publishes matching action and channel operation types and names', () => {
    expect(SWARM_TOOL_NAMES).toEqual([
      'swarm',
      'swarm_thread',
      'swarm_task',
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
      'stop',
      'interrupt',
      'resume',
      'kill',
      'retire',
      'title',
      'channel',
      'task',
      'monitor',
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
      | 'stop'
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
  })

  it('allows only coordinators to suggest prompts', () => {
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
  })

  it('normalizes prompt whitespace and truncates suggestions to 240 code points', () => {
    expect(normalizePromptSuggestionText('  Ask   @api\nabout\tstatus  ')).toBe(
      'Ask @api about status',
    )
    expect(normalizePromptSuggestionText('   \n\t  ')).toBeUndefined()
    expect(normalizePromptSuggestionText(null)).toBeUndefined()
    expect(normalizePromptSuggestionText('x'.repeat(280))).toBe('x'.repeat(240))
  })

  it('validates prompt text, sequence numbers and optional timestamps', () => {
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
  })

  it('omits blank or absent prompts in overview payloads', () => {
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
  })

  it('preserves missing, null and populated prompt suggestions in projections', () => {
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
})
