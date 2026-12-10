import { getSwarmProtocolDescriptor } from '../../protocol/index.ts'

export interface BoardStoreDescriptor {
  readonly logFileName: 'board.jsonl'
  readonly rosterFileName: 'members.json'
  readonly protocolVersion: string
  readonly maxPostBytes: number
}

export function buildBoardStoreDescriptor(): BoardStoreDescriptor {
  const protocol = getSwarmProtocolDescriptor()
  return {
    logFileName: 'board.jsonl',
    rosterFileName: 'members.json',
    protocolVersion: protocol.version,
    maxPostBytes: protocol.maxPostBytes,
  }
}
