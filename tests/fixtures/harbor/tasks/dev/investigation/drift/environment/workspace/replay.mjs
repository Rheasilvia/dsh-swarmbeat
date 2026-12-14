import { replay } from './batches.ts'
import { charge as left } from './left.mjs'
import { charge as right } from './right.mjs'

replay(left, right)
