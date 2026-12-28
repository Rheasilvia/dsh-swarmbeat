import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileIdentity } from './snapshot.ts'

async function directoryIdentity(path: string): Promise<string> {
  const info = await lstat(path, { bigint: true })
  if (!info.isDirectory()) throw new Error(`expected a physical workspace directory: ${path}`)
  return fileIdentity(info)
}

export function pinRoot(path: string): () => void {
  const identity = () => fileIdentity(lstatSync(path, { bigint: true }))
  const original = identity()
  return () => {
    if (original !== identity()) throw new Error(`workspace changed before release: ${path}`)
  }
}

export async function reserveRoot(container: string) {
  await mkdir(dirname(container), { recursive: true, mode: 0o700 })
  await directoryIdentity(dirname(container))
  await mkdir(container, { recursive: true, mode: 0o700 })
  const parent = await directoryIdentity(container)
  const location = await realpath(container)
  const id = randomUUID()
  const path = join(container, id)
  await mkdir(path, { mode: 0o700 })
  const identity = await directoryIdentity(path)
  const verify = async () => {
    if (
      (await directoryIdentity(container)) !== parent ||
      (await directoryIdentity(path)) !== identity ||
      (await realpath(path)) !== join(location, id)
    )
      throw new Error(`workspace allocation changed during creation: ${path}`)
  }
  await verify()
  return { id, path, verify }
}
