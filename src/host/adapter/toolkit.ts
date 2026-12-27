import { isNarratorMember, isVerifierMember, memberWorkspacesOf } from '@shared'
import {
  lookupOptionalService,
  readAgentWorkingDirectory,
  requireDshAgents,
  requireDshSubagents,
} from '@host/compat'
import { canonicalizePath, errorMessage, isPathWithin, isSamePath } from '@host/platform'
import { SwarmAddCodedError } from '@host/swarm'
import { assertValidMemberSeed } from './fork/seed.ts'
import { DSH_RUNTIME_PROVIDER_SERVICE, type DshProviderToolkit } from './provider.ts'
import { drainDisposers } from './sessions.ts'
import { applyDshModelSelection, toDshSelection } from './spawn/catalog.ts'

export function createDshProviderToolkit(): DshProviderToolkit {
  return {
    serviceName: DSH_RUNTIME_PROVIDER_SERVICE,
    lookupOptionalService,
    readAgentWorkingDirectory,
    requireDshAgents,
    requireDshSubagents,
    canonicalizePath,
    errorMessage,
    isPathWithin,
    isSamePath,
    isNarratorMember,
    isVerifierMember,
    memberWorkspacesOf,
    drainDisposers,
    createForkBoundaryError: (message, cause) =>
      cause === undefined
        ? new SwarmAddCodedError('fork_boundary_unsupported', message)
        : new SwarmAddCodedError('fork_boundary_unsupported', message, { cause }),
    createInvalidRequestError: (message, cause) =>
      cause === undefined
        ? new SwarmAddCodedError('invalid_request', message)
        : new SwarmAddCodedError('invalid_request', message, { cause }),
    assertValidMemberSeed: (seed) => assertValidMemberSeed(seed),
    applyDshModelSelection,
    toDshSelection,
  }
}
