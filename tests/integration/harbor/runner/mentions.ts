import { readFileSync } from 'node:fs'
import { parseMentions } from '@shared'

const text: unknown = JSON.parse(readFileSync(0, 'utf8'))
const closesRound =
  typeof text === 'string' &&
  /^\s*\[done\]/.test(text) &&
  parseMentions(text, { acceptUnknownChannels: true }).ordered.length === 0
process.stdout.write(String(closesRound))
