import { Board, createBoard } from './lib/board.ts'
import type {
  AddMemberInput,
  AppendPostInput,
  AppendPostResult,
  BoardOptions,
  BoardSnapshot,
  MemberMetadataPatch,
  ReadBoardOptions,
  ReadBoardResult,
} from './lib/board-types.ts'
import { buildBoardStoreDescriptor, type BoardStoreDescriptor } from './lib/descriptor.ts'

export { Board, createBoard }
export type {
  AddMemberInput,
  AppendPostInput,
  AppendPostResult,
  BoardOptions,
  BoardSnapshot,
  BoardStoreDescriptor,
  MemberMetadataPatch,
  ReadBoardOptions,
  ReadBoardResult,
}

export function describeBoardStore(): BoardStoreDescriptor {
  return buildBoardStoreDescriptor()
}
