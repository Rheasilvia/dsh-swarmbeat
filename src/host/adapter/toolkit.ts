import {
  isNarratorMember,
  isVerifierMember,
  memberWorkspacesOf,
  type SwarmAddErrorCode,
} from '@shared'
import {
  lookupOptionalService,
  readAgentWorkingDirectory,
  requireDshAgents,
  requireDshSubagents,
} from '@host/compat'
import { canonicalizePath, errorMessage, isSamePath } from '@host/platform'
import { SwarmAddCodedError } from '@host/swarm'
import * as isolation from './isolation.ts'
import { assertValidMemberSeed } from './fork/seed.ts'
import { DSH_RUNTIME_PROVIDER_SERVICE, type DshProviderToolkit } from './provider.ts'
import { drainDisposers } from './sessions.ts'
import { applyDshModelSelection, toDshSelection } from './spawn/catalog.ts'

const codedError =
  (code: SwarmAddErrorCode) =>
  (message: string, cause?: unknown): Error =>
    new SwarmAddCodedError(code, message, cause === undefined ? undefined : { cause })

export function createDshProviderToolkit(): DshProviderToolkit {
  return {
    serviceName: DSH_RUNTIME_PROVIDER_SERVICE,
    lookupOptionalService,
    readAgentWorkingDirectory,
    requireDshAgents,
    requireDshSubagents,
    isolation,
    canonicalizePath,
    errorMessage,
    isSamePath,
    isNarratorMember,
    isVerifierMember,
    memberWorkspacesOf,
    drainDisposers,
    createForkBoundaryError: codedError('fork_boundary_unsupported'),
    createInvalidRequestError: codedError('invalid_request'),
    createMultiDirWorkspaceError: codedError('multi_dir_workspace_unsupported'),
    assertValidMemberSeed: (seed) => assertValidMemberSeed(seed),
    applyDshModelSelection,
    toDshSelection,
  }
}
