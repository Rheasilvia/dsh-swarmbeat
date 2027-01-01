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
    out[key] = { ...base, ...overrides?.[key] }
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
  const { variants, parameters, description } = swarmJson
  return {
    description: isCoordinator ? description : canAdd ? variants.worker : variants.member,
    parameters: pickParameters(
      parameters,
      [
        'action',
        canAdd && 'name',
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
      ],
      {
        action: {
          enum: actionNames,
          ...(!isCoordinator && {
            description: canAdd ? variants.workerAction : variants.memberAction,
          }),
        },
        ...(!isCoordinator &&
          canAdd && {
            name: { description: variants.workerName },
            brief: { description: variants.workerBrief },
          }),
        ...(!canAdd && { model: { description: variants.memberModel } }),
      },
    ),
  }
}

function projectAll({ description, parameters }: ProjectedToolSchema): ProjectedToolSchema {
  return { description, parameters: pickParameters(parameters, Object.keys(parameters)) }
}

export const projectSwarmThreadToolSchema = (): ProjectedToolSchema => projectAll(swarmThreadJson)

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
  const { description, variants, parameters } = swarmTaskJson
  const filter = { description: variants.listFilter }
  return {
    description,
    parameters: pickParameters(
      parameters,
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
        action: { enum: ops, description: variants[publicRole] },
        ...(!isC && !isV && { thread_id: filter, owner: filter }),
        ...(isV && {
          evidence: { description: variants.verifierEvidence },
          expected_revision: { description: variants.verifierRevision },
        }),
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
  const { description, variants, parameters } = postMessageJson
  return {
    description: channelsEnabled ? description : variants.descriptionWithoutChannels,
    parameters: pickParameters(
      parameters,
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
      isCoordinator
        ? {
            to: { description: variants.coordinatorTo },
            text: { description: variants.coordinatorText },
          }
        : undefined,
    ),
  }
}

export function projectReadBoardToolSchema(channelsEnabled: boolean): ProjectedToolSchema {
  const { description, parameters } = readBoardJson
  return {
    description,
    parameters: pickParameters(
      parameters,
      Object.keys(parameters).filter((k) => channelsEnabled || k !== 'channel'),
    ),
  }
}

export function projectSwarmWaitToolSchema(
  channelsEnabled: boolean,
  canSuggest: boolean,
  publicRole: SwarmPublicRole,
): ProjectedToolSchema {
  const { description, variants, parameters } = swarmWaitJson
  const addressed = channelsEnabled
    ? parameters.mentions_only.description
    : variants.mentionsOnlyWithoutChannels
  const subscription =
    publicRole === 'monitor' || publicRole === 'narrator'
      ? variants[publicRole]
      : publicRole === 'verifier'
        ? `${variants.verifier} ${addressed}`
        : addressed
  return {
    description,
    parameters: pickParameters(
      parameters,
      ['since', 'mentions_only', canSuggest && 'suggest_prompt'],
      { mentions_only: { description: subscription } },
    ),
  }
}

export const projectStageArtifactToolSchema = (): ProjectedToolSchema =>
  projectAll(stageArtifactJson)
