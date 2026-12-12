import { existsSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { z } from 'zod'

const read = (path: string) => readFileSync(path, 'utf8')
const readmes = ['README.md', 'README.zh.md']

it('points the package, guides and release assets at the same SwarmBeat repository', () => {
  const repo = 'https://github.com/Rheasilvia/dsh-swarmbeat'
  const pkg = z
    .object({
      name: z.literal('dsh-swarmbeat'),
      version: z.string(),
      repository: z.object({ url: z.literal(`git+${repo}.git`) }),
      homepage: z.literal(`${repo}#readme`),
      bugs: z.object({ url: z.literal(`${repo}/issues`) }),
    })
    .parse(JSON.parse(read('package.json')))
  const archive = `${pkg.name}-${pkg.version}.tgz`
  for (const file of readmes) {
    const guide = read(file)
    expect(guide).toContain(`${repo}/releases/tag/v${pkg.version}`)
    const download = `${repo}/releases/download/v${pkg.version}/${archive}`
    expect(guide).toContain(`](${download})`)
    expect(guide).toContain(`](${download}.sha256)`)
  }
})

it('offers the same initial collaboration screenshot and language switch in both guides', () => {
  const shots = z
    .array(z.string().regex(/^docs\/images\/[\w-]+\.png$/))
    .min(1)
    .max(8)
    .parse(JSON.parse(read('screenshots.json')))
  for (const path of shots) {
    expect(readFileSync(path).subarray(1, 4).toString('ascii')).toBe('PNG')
  }
  for (const file of readmes) {
    const guide = read(file)
    expect(guide).toContain(`href="${readmes.find((other) => other !== file)}"`)
    expect(guide.match(/!\[[^\]]+\]\(([^)]+)\)/)?.[1]).toBe(shots[0])
    for (const [, path] of guide.matchAll(/(?:\]\(|(?:src(?:set)?|href)=")([^"#)]+)/g)) {
      if (path && !path.startsWith('https://')) expect(existsSync(path), path).toBe(true)
    }
  }
})

it('lists the supported DSH releases and the same local setup in both languages', () => {
  const pkg = z
    .object({ name: z.string(), version: z.string(), engines: z.object({ dsh: z.string() }) })
    .parse(JSON.parse(read('package.json')))
  const commands = readmes.map((file) => {
    const guide = read(file)
    const rows = [...guide.matchAll(/^\|\s*`([0-9][^`]+)`\s*\|/gm)].map((row) => row[1])
    expect(rows).toEqual(pkg.engines.dsh.split(' || '))
    expect(guide).toContain(`${pkg.name}-${pkg.version}.tgz`)
    expect(guide).toMatch(/^\/beat .+/m)
    const shell = [...guide.matchAll(/```sh\n([\s\S]*?)\n```/g)].map((block) => block[1]).join('\n')
    for (const profile of ['web', 'desktop']) {
      expect(shell).toContain(`plugin --profile ${profile} add`)
      expect(shell).toContain(`plugin --profile ${profile} remove ${pkg.name}`)
    }
    return shell
  })
  expect(commands[0]).toBe(commands[1])
})
