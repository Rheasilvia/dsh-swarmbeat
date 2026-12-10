import {
  Board,
  createBoard,
  type AddMemberInput,
  type AppendPostInput,
  type AppendPostResult,
  type BoardOptions,
  type BoardSnapshot,
  type ReadBoardOptions,
  type ReadBoardResult,
} from './lib/board.ts'
import { buildBoardStoreDescriptor, type BoardStoreDescriptor } from './lib/descriptor.ts'

export { Board, createBoard }
export type {
  AddMemberInput,
  AppendPostInput,
  AppendPostResult,
  BoardOptions,
  BoardSnapshot,
  BoardStoreDescriptor,
  ReadBoardOptions,
  ReadBoardResult,
}

export function describeBoardStore(): BoardStoreDescriptor {
  return buildBoardStoreDescriptor()
}
