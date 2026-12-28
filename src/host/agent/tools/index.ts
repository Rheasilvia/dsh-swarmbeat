import type { SwarmPublicRole, SwarmToolName } from '@shared'
import postMessageJson from './post-message.json'
import readBoardJson from './read-board.json'
import stageArtifactJson from './stage-artifact.json'
import swarmTaskJson from './swarm-task.json'
import swarmThreadJson from './swarm-thread.json'
import swarmWaitJson from './swarm-wait.json'
import swarmJson from './swarm.json'

export type JsonParameterMap = Readonly<Record<string, Readonly<Record<string, unknown>>>>

export interface ToolJsonSchemaSpec {
  readonly name: SwarmToolName
  readonly description: string
  readonly variants?: Readonly<Record<string, string>>
  readonly parameters: JsonParameterMap
}

export interface ProjectedToolSchema {
  readonly description: string
  readonly parameters: Record<string, Record<string, unknown>>
}

export const TOOL_JSON_SCHEMAS: Readonly<Record<SwarmToolName, ToolJsonSchemaSpec>> = {
  swarm: swarmJson as ToolJsonSchemaSpec,
  swarm_thread: swarmThreadJson as ToolJsonSchemaSpec,
  swarm_task: swarmTaskJson as ToolJsonSchemaSpec,
  post_message: postMessageJson as ToolJsonSchemaSpec,
  read_board: readBoardJson as ToolJsonSchemaSpec,
  swarm_wait: swarmWaitJson as ToolJsonSchemaSpec,
  stage_artifact: stageArtifactJson as ToolJsonSchemaSpec,
}

function pickParameters(
  source: JsonParameterMap,
  keys: ReadonlyArray<string | false>,
  overrides?: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const key of keys) {
    if (!key) continue
    const base = source[key]
    if (!base) throw new Error(`Missing parameter "${key}" in tool schema`)
    const patch = overrides?.[key]
    out[key] = patch ? { ...base, ...patch } : { ...base }
  }
  return out
}

export function projectSwarmToolSchema(options: {
  readonly actionNames: readonly string[]
  readonly isCoordinator: boolean
  readonly channelsEnabled: boolean
}): ProjectedToolSchema {
  const { actionNames, isCoordinator, channelsEnabled } = options
  const canAdd = actionNames.includes('add')
  const canCh = channelsEnabled && actionNames.includes('channel')
  const spec = TOOL_JSON_SCHEMAS.swarm
  return {
    description: `${spec.description} (actions: ${actionNames.join(', ')}).`,
    parameters: pickParameters(
      spec.parameters,
      [
        'action',
        'name',
        isCoordinator && 'instruction',
        isCoordinator && 'role',
        canAdd && 'brief',
        canAdd && 'n',
        canAdd && 'tasks',
        canAdd && 'fork',
        canAdd && 'workspace',
        canAdd && 'paths',
        canAdd && channelsEnabled && 'channels',
        canAdd && 'task_id',
        canAdd && 'thread_id',
        'model',
        'provider',
        isCoordinator && 'title',
        canCh && 'op',
        canCh && 'channel',
        canCh && 'topic',
        isCoordinator && 'mode',
        isCoordinator && 'threshold_ms',
        isCoordinator && 'reason',
      ],
      {
        action: {
          enum: actionNames,
          ...(isCoordinator
            ? {}
            : { description: spec.variants?.['memberActionDescription'] ?? '' }),
        },
      },
    ),
  }
}

export const projectSwarmThreadToolSchema = (): ProjectedToolSchema => ({
  description: TOOL_JSON_SCHEMAS.swarm_thread.description,
  parameters: pickParameters(
    TOOL_JSON_SCHEMAS.swarm_thread.parameters,
    Object.keys(TOOL_JSON_SCHEMAS.swarm_thread.parameters),
  ),
})

export function projectSwarmTaskToolSchema(publicRole: SwarmPublicRole): ProjectedToolSchema {
  const isC = publicRole === 'coordinator'
  const isW = publicRole === 'worker'
  const isV = publicRole === 'verifier'
  const ops = isC
    ? ['list', 'get', 'create', 'assign', 'assign_reviewer', 'update', 'move', 'reopen']
    : isV
      ? ['list', 'get', 'verdict']
      : isW
        ? ['list', 'get', 'update', 'submit']
        : ['list', 'get']
  const spec = TOOL_JSON_SCHEMAS.swarm_task
  const filter = { description: spec.variants?.['listFilter'] }
  return {
    description: spec.description,
    parameters: pickParameters(
      spec.parameters,
      [
        'action',
        'task_id',
        !isV && 'thread_id',
        !isV && 'owner',
        !isV && 'state',
        isC && 'title',
        isC && 'acceptance',
        isC && 'review_policy',
        isC && 'reviewer_id',
        isC && 'brief',
        (isC || isW) && 'waiting',
        (isC || isW) && 'progress',
        (isC || isW) && 'ref_seq',
        (isC || isW || isV) && 'expected_revision',
        isW && 'summary',
        (isW || isV) && 'evidence',
        isV && 'submission_id',
        isV && 'decision',
        isV && 'assignment_version',
        isV && 'reason',
      ],
      {
        action: {
          enum: ops,
          description: spec.variants?.[publicRole] ?? spec.parameters['action']?.['description'],
        },
        ...(!isC && !isV ? { thread_id: filter, owner: filter } : {}),
        ...(isV && spec.variants?.['verifierEvidence']
          ? { evidence: { description: spec.variants['verifierEvidence'] } }
          : {}),
      },
    ),
  }
}

export function projectPostMessageToolSchema(options: {
  readonly channelsEnabled: boolean
  readonly canSuggest: boolean
  readonly isCoordinator: boolean
}): ProjectedToolSchema {
  const { channelsEnabled, canSuggest, isCoordinator } = options
  const spec = TOOL_JSON_SCHEMAS.post_message
  return {
    description: channelsEnabled
      ? spec.description
      : (spec.variants?.['descriptionWithoutChannels'] ?? spec.description),
    parameters: pickParameters(
      spec.parameters,
      [
        'to',
        'text',
        'request_id',
        'kind',
        'task_id',
        'thread_id',
        channelsEnabled && 'channel',
        canSuggest && 'suggest_prompt',
      ],
      isCoordinator ? { text: { description: spec.variants?.['coordinatorText'] } } : undefined,
    ),
  }
}

export function projectReadBoardToolSchema(channelsEnabled: boolean): ProjectedToolSchema {
  const spec = TOOL_JSON_SCHEMAS.read_board
  return {
    description: spec.description,
    parameters: pickParameters(
      spec.parameters,
      Object.keys(spec.parameters).filter((k) => channelsEnabled || k !== 'channel'),
    ),
  }
}

export function projectSwarmWaitToolSchema(
  channelsEnabled: boolean,
  canSuggest: boolean,
): ProjectedToolSchema {
  const spec = TOOL_JSON_SCHEMAS.swarm_wait
  return {
    description: spec.description,
    parameters: pickParameters(
      spec.parameters,
      ['since', 'mentions_only', canSuggest && 'suggest_prompt'],
      channelsEnabled
        ? undefined
        : {
            mentions_only: {
              description: spec.variants?.['mentionsOnlyWithoutChannels'] ?? '',
            },
          },
    ),
  }
}

export const projectStageArtifactToolSchema = (): ProjectedToolSchema => ({
  description: TOOL_JSON_SCHEMAS.stage_artifact.description,
  parameters: pickParameters(
    TOOL_JSON_SCHEMAS.stage_artifact.parameters,
    Object.keys(TOOL_JSON_SCHEMAS.stage_artifact.parameters),
  ),
})
