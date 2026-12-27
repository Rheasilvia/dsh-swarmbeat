import { isVerifierMember, memberWorkspacesOf } from '@shared'
import {
  lookupOptionalService,
  readAgentWorkingDirectory,
  requireDshAgents,
  requireDshSubagents,
} from '@host/compat'
import { canonicalizePath, errorMessage, isSamePath } from '@host/platform'
import { SwarmAddCodedError } from '@host/swarm'
import { assertValidMemberSeed } from './fork/seed.ts'
import { DSH_RUNTIME_PROVIDER_SERVICE, type DshProviderToolkit } from './provider.ts'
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
    isSamePath,
    isVerifierMember,
    memberWorkspacesOf,
    createForkBoundaryError: (message, cause) =>
      cause === undefined
        ? new SwarmAddCodedError('fork_boundary_unsupported', message)
        : new SwarmAddCodedError('fork_boundary_unsupported', message, { cause }),
    assertValidMemberSeed: (seed) => assertValidMemberSeed(seed),
    applyDshModelSelection,
    toDshSelection,
  }
}
