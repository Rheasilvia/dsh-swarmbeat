import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'

const require = createRequire(import.meta.url)
const semver = z
  .object({
    satisfies: z.function({
      input: [z.string(), z.string(), z.object({ includePrerelease: z.boolean() }).optional()],
      output: z.boolean(),
    }),
  })
  .parse(require('semver'))

const read = (path: string) => readFileSync(path, 'utf8')
const readmes = ['README.md', 'README.zh.md']

it('uses the local banner as the first image in both guides', () => {
  const bannerPath = 'docs/brand/swarmbeat-banner.svg'
  expect(existsSync(bannerPath)).toBe(true)
  const bannerSource = read(bannerPath)
  expect(bannerSource.trimStart().startsWith('<svg')).toBe(true)
  for (const file of readmes) {
    const guide = read(file)
    expect(guide.match(/<img\b[^>]*>/)?.[0], file).toBe(
      `<img src="${bannerPath}" width="720" alt="SwarmBeat">`,
    )
    const [header] = guide.split('\n\n')
    expect(header).not.toContain('<picture')
    expect(guide).not.toContain('prefers-color-scheme')
  }
})

it('presents official release copy without prerelease labels, stale 3-host claims or scratch links', () => {
  for (const file of [
    ...readmes,
    'docs/DETAIL.md',
    'docs/DETAIL.zh.md',
    'docs/releases.md',
    'docs/releases.zh.md',
  ]) {
    const doc = read(file)
    expect(doc).not.toMatch(/prerelease/i)
    expect(doc).not.toContain('预发行版')
    expect(doc).not.toContain('.scratch/')
  }
  for (const file of readmes) {
    const guide = read(file)
    expect(guide).not.toContain('all three versions')
    expect(guide).not.toContain('仅 `0.3.0-alpha.1`')
    expect(guide).not.toContain('only on `0.3.0-alpha.1`')
    expect(guide).toMatch(/sdk-preset[\s\S]{0,80}0\.3\.0-rc\.5/)
  }
  for (const [file, url] of [
    ['docs/DETAIL.md', 'https://github.com/Rheasilvia/dsh-swarmbeat#readme'],
    ['docs/DETAIL.zh.md', 'https://github.com/Rheasilvia/dsh-swarmbeat/blob/main/README.zh.md'],
  ] as const) {
    const detail = read(file)
    expect(detail).toContain('dsh-swarmbeat')
    expect(detail).toMatch(/^\/swarmit .+/m)
    expect(detail).toContain(url)
  }
})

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
    const [header] = guide.split('\n\n')
    expect(header, file).toContain(
      `<a href="${repo}/releases/tag/v${pkg.version}">v${pkg.version}</a>`,
    )
    const download = `${repo}/releases/download/v${pkg.version}/${archive}`
    expect(guide).toContain(`](${download})`)
    expect(guide).toContain(`](${download}.sha256)`)
  }
})

it('keeps the demo, animated preview and static player cover in the repository', () => {
  const preview = 'docs/media/swarmbeat-preview.webp'
  const demo = 'docs/media/swarmbeat-demo.mp4'
  const webp = readFileSync(preview)
  expect(webp.toString('ascii', 8, 12)).toBe('WEBP')
  expect(webp.includes('ANIM')).toBe(true)
  const cover = readFileSync('docs/media/swarmbeat-cover.webp')
  expect(cover.toString('ascii', 8, 12)).toBe('WEBP')
  expect(cover.includes('ANIM')).toBe(false)
  expect(readFileSync(demo).toString('ascii', 4, 8)).toBe('ftyp')
})

it('shows the same GitHub video directly below the header in both guides', () => {
  const attachment = /^https:\/\/github\.com\/user-attachments\/assets\/[\da-f-]{36}$/
  const [english, chinese] = readmes.map((file) => {
    const guide = read(file)
    expect(guide, file).not.toContain('swarmbeat-demo.mp4?raw=true')
    const videos = guide.split('\n\n').filter((paragraph) => attachment.test(paragraph))
    expect(videos, file).toHaveLength(1)
    expect(guide.split('\n\n')[1], file).toBe(videos[0])
    expect(guide, file).not.toContain('docs/media/swarmbeat-cover.webp')
    return videos[0]
  })
  expect(english).toBe(chinese)
})

it('pairs the market gallery with the full screenshots in both guides', () => {
  const cards = z
    .array(z.string().regex(/^docs\/images\/market\/[\w-]+\.webp$/))
    .min(1)
    .max(8)
    .parse(JSON.parse(read('screenshots.json')))
  expect(cards[0]).toBe('docs/images/market/board.webp')
  expect(new Set(cards).size).toBe(cards.length)
  const shots = cards.map((card) => {
    const webp = readFileSync(card)
    expect(webp.toString('ascii', 0, 4), card).toBe('RIFF')
    expect(webp.toString('ascii', 8, 12), card).toBe('WEBP')
    const original = card.replace('/market/', '/').replace(/\.webp$/, '.png')
    expect(readFileSync(original).toString('ascii', 1, 4), original).toBe('PNG')
    return original
  })
  for (const [file, card, shot] of cards.flatMap((c, i) =>
    readmes.map((f) => [f, c, shots[i]!] as const),
  )) {
    const guide = read(file)
    expect(guide, `${file} missing ${card}`).toContain(card)
    expect(guide, `${file} missing ${shot}`).toContain(shot)
  }
  for (const [file, whatsNewHeading, compatibilityHeading] of [
    ['README.md', "## What's new", '## Choose your DSH version'],
    ['README.zh.md', '## 版本新特性', '## 选择 DSH 版本'],
  ] as const) {
    const guide = read(file)
    expect(guide).toContain(`href="${readmes.find((other) => other !== file)}"`)
    const whatsNewIdx = guide.indexOf(whatsNewHeading)
    const compatibilityIdx = guide.indexOf(compatibilityHeading)
    const preamble = guide.slice(0, whatsNewIdx)
    expect(preamble).not.toContain('More screenshots')
    expect(preamble).not.toContain('更多实机截图')
    const releaseSection = guide.slice(whatsNewIdx, compatibilityIdx)
    for (const card of cards) expect(releaseSection).toContain(card)
    for (const shot of shots) expect(releaseSection).toContain(shot)
    for (const [, path] of guide.matchAll(/(?:\]\(|(?:src(?:set)?|href)=")([^"?#)]+)/g)) {
      if (path && !path.startsWith('https://')) expect(existsSync(path), path).toBe(true)
    }
  }
})

it('leads with dsh-market install, documents npm CLI and 24-hour pin, and folds archive fallbacks in both guides', () => {
  const pkg = z
    .object({ name: z.string(), version: z.string() })
    .parse(JSON.parse(read('package.json')))
  const archive = `${pkg.name}-${pkg.version}.tgz`
  const powershellBlocks = readmes.map((file) => {
    const guide = read(file)
    const marketIndex = guide.indexOf('dsh-market')
    const npmCliIndex = guide.indexOf(`dsh plugin --profile web add ${pkg.name}`)
    const archiveIndex = guide.indexOf(archive)
    expect(marketIndex).toBeGreaterThan(-1)
    expect(npmCliIndex).toBeGreaterThan(marketIndex)
    expect(archiveIndex).toBeGreaterThan(npmCliIndex)
    expect(guide).toContain('dshmarket')
    expect(guide).toContain(`${pkg.name}@${pkg.version}`)
    expect(guide).toContain(`dsh plugin --profile desktop add ${pkg.name}`)
    const details = [...guide.matchAll(/<details>[\s\S]*?<\/details>/g)].map((match) => match[0])
    expect(details.length).toBeGreaterThanOrEqual(2)
    expect(
      details.some((block) => block.includes(archive) && block.includes(`${archive}.sha256`)),
    ).toBe(true)
    expect(details.some((block) => block.includes('pnpm pack'))).toBe(true)
    return [...guide.matchAll(/```powershell\n([\s\S]*?)\n```/g)]
      .map((block) => block[1])
      .join('\n')
  })
  expect(powershellBlocks[0]).toBeTruthy()
  expect(powershellBlocks[0]).toBe(powershellBlocks[1])
})

it('lists the supported DSH releases and the same local setup in both languages', () => {
  const pkg = z
    .object({ name: z.string(), version: z.string(), engines: z.object({ dsh: z.string() }) })
    .parse(JSON.parse(read('package.json')))
  const candidateHosts = [
    ...read('.github/workflows/candidate.yml').matchAll(
      /- key: \S+\n\s+version: (\S+)\n\s+revision: [0-9a-f]{40}/g,
    ),
  ].map((match) => match[1] ?? '')
  for (const host of candidateHosts) {
    expect(semver.satisfies(host, pkg.engines.dsh, { includePrerelease: true }), host).toBe(true)
  }
  const verifiedHosts = candidateHosts
  expect(verifiedHosts).toEqual(['0.3.0-rc.5', '0.4.0-rc.1'])
  const publishedRange = pkg.engines.dsh
  expect(publishedRange).toBe('^0.3.0-rc.1 || ^0.4.0-rc.1')
  const commands = readmes.map((file) => {
    const guide = read(file)
    expect(guide).not.toContain('0.2.2-rc.5')
    const rows = [...guide.matchAll(/^\|\s*`([0-9][^`]+)`\s*\|/gm)].map((row) => row[1])
    expect(rows).toEqual(verifiedHosts)
    expect(guide).toContain(publishedRange)
    expect(guide).toContain(`${pkg.name}-${pkg.version}.tgz`)
    expect(guide).toMatch(/^\/swarmit .+/m)
    const shell = [...guide.matchAll(/```sh\n([\s\S]*?)\n```/g)].map((block) => block[1]).join('\n')
    for (const profile of ['web', 'desktop']) {
      expect(shell).toContain(`plugin --profile ${profile} add`)
      expect(shell).toContain(`plugin --profile ${profile} remove ${pkg.name}`)
    }
    return shell
  })
  expect(commands[0]).toBe(commands[1])
})

it('documents dual-host runtime policy, Verified Host Matrix, in-place 0.3->0.4 upgrades, and /beat retirement in bilingual guides and details', () => {
  for (const [file, required] of [
    [
      'README.md',
      [
        '^0.3.0-rc.1 || ^0.4.0-rc.1',
        'Declared Compatibility Range',
        'Runtime Compatibility',
        'Verified Host Matrix',
        '0.3.0-rc.5',
        '42235f1263a2',
        '0.4.0-rc.1',
        'a27af8b2726e',
        '0.4.0-rc.N',
        '0.4.x',
        '0.4.1-rc.1',
        '0.4.0-rc.1.preview',
        'darwin-arm64',
        'candidate.yml',
        '0.3',
        '0.4',
        'without reinstalling',
        'separate',
        'downgrade',
        'retired',
        '/agy-swarm',
      ],
    ],
    [
      'README.zh.md',
      [
        '^0.3.0-rc.1 || ^0.4.0-rc.1',
        '声明兼容范围',
        '运行时兼容性',
        '已验证宿主矩阵',
        '0.3.0-rc.5',
        '42235f1263a2',
        '0.4.0-rc.1',
        'a27af8b2726e',
        '0.4.0-rc.N',
        '0.4.x',
        '0.4.1-rc.1',
        '0.4.0-rc.1.preview',
        'darwin-arm64',
        'candidate.yml',
        '0.3',
        '0.4',
        '无需重装',
        '独立',
        '降级',
        '退役',
        '/agy-swarm',
      ],
    ],
    [
      'docs/DETAIL.md',
      [
        '^0.3.0-rc.1 || ^0.4.0-rc.1',
        '0.3.0-rc.5',
        '0.4.0-rc.1',
        '0.4.0-rc.N',
        '0.4.1-rc.1',
        '0.4.0-rc.1.preview',
        'without reinstalling',
        'downgrade',
        'retired',
        '/agy-swarm',
      ],
    ],
    [
      'docs/DETAIL.zh.md',
      [
        '^0.3.0-rc.1 || ^0.4.0-rc.1',
        '0.3.0-rc.5',
        '0.4.0-rc.1',
        '0.4.0-rc.N',
        '0.4.1-rc.1',
        '0.4.0-rc.1.preview',
        '无需重装',
        '降级',
        '退役',
        '/agy-swarm',
      ],
    ],
  ] as const) {
    const content = read(file)
    for (const token of required) {
      expect(content, `${file} missing ${token}`).toContain(token)
    }
    const activeCopy = file.startsWith('README')
      ? content.replace(
          /<details>\s*<summary><strong>(?:Earlier versions|历史版本)[\s\S]*?<\/details>/,
          '',
        )
      : content
    for (const stale of [
      '`/beat` is deprecated',
      '`/beat` 已废弃',
      'deprecated `/beat`',
      '已废弃的 `/beat`',
    ]) {
      expect(activeCopy, `${file} retains stale /beat claim: ${stale}`).not.toContain(stale)
    }
  }
})

it('documents the 12-row dual-anchor profile matrix and truthful verification scope in docs/profile-matrix.md', () => {
  const matrix = read('docs/profile-matrix.md')
  for (const token of [
    '^0.3.0-rc.1 || ^0.4.0-rc.1',
    '0.3.0-rc.5',
    '42235f1263a2',
    '0.4.0-rc.1',
    'a27af8b2726e',
    'profiles-rc3.jsonl',
    'profiles-rc4.jsonl',
    '12',
    'darwin-arm64',
    'candidate.yml',
  ]) {
    expect(matrix, `docs/profile-matrix.md missing ${token}`).toContain(token)
  }
  const tableRows = [
    ...matrix.matchAll(
      /^\|\s*`(headless|acp|sdk|sdk-minimal|sdk-preset|custom)`\s*\|\s*Passed\s*\|\s*Passed\s*\|/gm,
    ),
  ]
  expect(tableRows).toHaveLength(6)
})

it('aligns contributor skills, AGENTS, GLOSSARY, CONTRIBUTING, and install-sources with dual-anchor verification and /beat retirement', () => {
  const compatSkill = read('.agents/skills/dsh-compatibility/SKILL.md')
  for (const token of [
    '^0.3.0-rc.1 || ^0.4.0-rc.1',
    '0.3.0-rc.5',
    '0.4.0-rc.1',
    '0.2.2-rc.5,0.5.0',
    '0.4.1-rc.1',
    '0.4.0-rc.1.preview',
    'scripts/typecheck-dual-sdk.ts --dsh04-sdk',
    '0033-dsh-host-admission-and-adapters.md',
  ]) {
    expect(compatSkill, `dsh-compatibility skill missing ${token}`).toContain(token)
  }
  expect(compatSkill).not.toContain('0.2.2-rc.5,0.4.0-rc.1')

  const integrationSkill = read('.agents/skills/dsh-integration-test/SKILL.md')
  for (const token of [
    '^0.3.0-rc.1 || ^0.4.0-rc.1',
    '0.3.0-rc.5',
    '0.4.0-rc.1',
    '12 GUI reports',
    '12 Linux non-GUI profile rows',
    '24 install-source checks',
    '0.2.2-rc.5,0.5.0',
    'tests/integration/dual-anchor/run.ts',
  ]) {
    expect(integrationSkill, `dsh-integration-test skill missing ${token}`).toContain(token)
  }
  expect(integrationSkill).not.toContain('0.2.2-rc.5,0.4.0-rc.1')
  expect(integrationSkill).not.toContain('verified as a deprecated alias')

  const releaseSkill = read('.agents/skills/release/SKILL.md')
  for (const token of [
    '^0.3.0-rc.1 || ^0.4.0-rc.1',
    '0.3.0-rc.5',
    '0.4.0-rc.1',
    '0.2.2-rc.5,0.5.0',
    '0.4.1-rc.1',
    '0.4.0-rc.1.preview',
    '12 GUI reports',
    '12 non-GUI profile rows',
    '24 source',
    'scripts/typecheck-dual-sdk.ts --dsh04-sdk',
  ]) {
    expect(releaseSkill, `release skill missing ${token}`).toContain(token)
  }
  expect(releaseSkill).not.toContain('0.2.2-rc.5,0.4.0-rc.1')
  expect(releaseSkill).not.toContain('1-anchor')
  expect(releaseSkill).not.toContain('all 6 GUI reports')

  const projectDocsSkill = read('.agents/skills/project-docs/SKILL.md')
  for (const token of [
    'Declared Compatibility Range',
    'Runtime Compatibility',
    'Verified Host Matrix',
    '0.3',
    '0.4',
    '/beat',
  ]) {
    expect(projectDocsSkill, `project-docs skill missing ${token}`).toContain(token)
  }

  const agents = read('AGENTS.md')
  expect(agents).toContain('0035-swarm-activation-and-session-history.md')
  expect(agents).toContain('0033-dsh-host-admission-and-adapters.md')
  expect(agents).not.toContain('for `/swarmit` and the deprecated `/beat` alias')

  const glossary = read('GLOSSARY.md')
  expect(glossary).not.toContain('planned retirement of the `/beat` alias')
  expect(glossary).toContain('retirement of the `/beat` alias')

  const contributing = read('CONTRIBUTING.md')
  expect(contributing).toContain('0035-swarm-activation-and-session-history.md')
  expect(contributing).toContain('12 GUI runs')
  expect(contributing).toContain('0.5.0')
  expect(contributing).not.toContain('`0.2.2-rc.5` and `0.4.0-rc.1` negative checks')

  const protocolSkill = read('.agents/skills/swarm-protocol/SKILL.md')
  expect(protocolSkill).not.toContain('remains a deprecated compatibility alias')
  expect(protocolSkill).toContain('0035-swarm-activation-and-session-history.md')

  const uiSkill = read('.agents/skills/swarm-ui/SKILL.md')
  expect(uiSkill).not.toContain('and deprecated `/beat`')

  const installSources = read('docs/agents/install-sources.md')
  expect(installSources).toContain('0.3.0-rc.5')
  expect(installSources).toContain('0.4.0-rc.1')
})

it('keeps relative links valid in contributor and release guides', () => {
  const contributorDocs = [
    'AGENTS.md',
    'CONTRIBUTING.md',
    'GLOSSARY.md',
    'CODING_STANDARDS.md',
    'docs/DETAIL.md',
    'docs/DETAIL.zh.md',
    'docs/releases.md',
    'docs/releases.zh.md',
    'docs/profile-matrix.md',
    'docs/specs/dsh-0-3-0-4-compatibility.md',
    'docs/specs/protocol-calibration-285mb.md',
    'docs/specs/reel-stage-ux.md',
    'docs/specs/resilient-board-stream.md',
    'docs/adr/0017-explicit-forks-and-transcript-boundaries.md',
    'docs/adr/0018-harbor-evaluation-architecture-and-adoption-gates.md',
    'docs/adr/0020-host-deep-seams-and-single-authorities.md',
    'docs/adr/0021-client-deep-seams-feature-locality-and-zero-allowlist-testing.md',
    'docs/adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md',
    'docs/adr/0023-swarmit-command-and-beat-compatibility.md',
    'docs/adr/0024-in-chat-settings-and-volatile-profile-config.md',
    'docs/adr/0025-css-modules-bundle-and-ci-optimization.md',
    'docs/adr/0026-drop-dsh-0-2-compatibility.md',
    'docs/adr/0027-host-platform-layer-and-workspace-hardening.md',
    'docs/adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md',
    'docs/adr/0029-authoritative-stage-version-and-live-only-artifacts.md',
    'docs/adr/0030-post-finish-swarm-isolation-and-member-resume-guard.md',
    'docs/adr/0031-resilient-multiplexed-board-stream-and-host-nonblocking-io.md',
    'docs/adr/0032-plan-c-reliability-tasks-and-explicit-roles.md',
    'docs/adr/0033-dsh-host-admission-and-adapters.md',
    'docs/adr/0034-swarmbeat-storage-migration.md',
    'docs/adr/0035-swarm-activation-and-session-history.md',
    'docs/agents/domain.md',
    'docs/agents/install-sources.md',
    'docs/agents/issue-tracker.md',
    'docs/agents/triage-labels.md',
    '.agents/skills/dsh-compatibility/SKILL.md',
    '.agents/skills/dsh-integration-test/SKILL.md',
    '.agents/skills/project-docs/SKILL.md',
    '.agents/skills/release/SKILL.md',
    '.agents/skills/swarm-protocol/SKILL.md',
    '.agents/skills/swarm-ui/SKILL.md',
  ]
  for (const docPath of contributorDocs) {
    const content = read(docPath)
    for (const [, target] of content.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (!target || target.startsWith('https://') || target.startsWith('http://')) continue
      expect(existsSync(resolve(dirname(docPath), target)), `${docPath} -> ${target}`).toBe(true)
    }
  }
})

it('marks ADR-0022 and protocol-calibration-285mb implemented and records the workspace-fork amendment', () => {
  const adr0022 = read('docs/adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md')
  expect(adr0022).toMatch(/^- \*\*Implementation\*\*:\s*Implemented$/m)
  expect(adr0022).not.toContain('- **Implementation**: Planned')

  const calibrationSpec = read('docs/specs/protocol-calibration-285mb.md')
  expect(calibrationSpec).toMatch(/^Status:\s*implemented$/m)
  expect(calibrationSpec).not.toContain('Status: ready-for-agent')

  const explicitForksSpec = read('docs/specs/explicit-forks.md')
  expect(explicitForksSpec).toMatch(/share.*branch|branch.*share/)
  expect(explicitForksSpec).toMatch(/atomic rollback/i)
  expect(explicitForksSpec).toContain('workspace: "inherit"')
})

it('marks dsh-0-3-0-4-compatibility spec and ADRs 0033-0035 implemented with truthful CI status and ADR-0033 bundle budget amendment', () => {
  const expectedStatus =
    'Implemented (local macOS dual-anchor verified; Linux/Windows cross-platform CI matrix pending workflow run)'
  const stalePreEditSha = 'bdc61825b1362af1ebf76cc8fa72ef051a800b7dadb4566c7d4f0cc757a1e8f4'

  const compatSpec = read('docs/specs/dsh-0-3-0-4-compatibility.md')
  expect(compatSpec).toContain(expectedStatus)
  expect(compatSpec).not.toContain(stalePreEditSha)
  expect(compatSpec).not.toContain('implementation pending')
  expect(compatSpec).not.toContain('Support remains pending until')
  for (const token of [
    '42235f1263a2',
    'a27af8b2726e',
    'bb6cdc38265d',
    'darwin-arm64',
    'windows-acl',
    'landlock',
    'seatbelt',
    'candidate.yml',
  ]) {
    expect(compatSpec, `compat spec missing ${token}`).toContain(token)
  }

  for (const [adrPath, forbidden] of [
    [
      'docs/adr/0033-dsh-host-admission-and-adapters.md',
      ['Accepted for implementation', 'Support for DSH 0.4 is pending'],
    ],
    [
      'docs/adr/0034-swarmbeat-storage-migration.md',
      ['Accepted for implementation', 'is planned.'],
    ],
    [
      'docs/adr/0035-swarm-activation-and-session-history.md',
      [
        'Accepted for implementation',
        'must ship on both supported Host lines before enabling 0.4',
        'SwarmBeat currently calls',
      ],
    ],
  ] as const) {
    const content = read(adrPath)
    expect(content, `${adrPath} should record truthful implementation status`).toContain(
      expectedStatus,
    )
    expect(content, `${adrPath} should not hardcode stale pre-edit digest`).not.toContain(
      stalePreEditSha,
    )
    for (const stale of forbidden) {
      expect(content, `${adrPath} retains pending wording: ${stale}`).not.toContain(stale)
    }
  }

  const adr0033 = read('docs/adr/0033-dsh-host-admission-and-adapters.md')
  for (const token of [
    'lib/index.js',
    'lib/client.js',
    'lib/providers/dsh-03.js',
    'lib/providers/dsh-04.js',
    'lib/providers/shared.js',
    'MAX_TARBALL_BYTES',
    '348_000',
    '0025-css-modules-bundle-and-ci-optimization.md',
  ]) {
    expect(adr0033, `ADR-0033 missing budget amendment token: ${token}`).toContain(token)
  }

  const adr0025 = read('docs/adr/0025-css-modules-bundle-and-ci-optimization.md')
  expect(adr0025).toContain('0033-dsh-host-admission-and-adapters.md')
})

it('links the delivery and workspace budget decisions to the model context rules', () => {
  const workspace = '0037-private-workspace-ownership.md'
  const context = '0038-model-context-budget.md'
  expect(read('docs/adr/0033-dsh-host-admission-and-adapters.md')).toContain(workspace)
  const ownership = read('docs/adr/' + workspace)
  for (const limit of ['435_000', '135_500', '136_000', '356_000'])
    expect(ownership).toContain(limit)
  expect(ownership).toContain(context)
  expect(read('AGENTS.md')).toContain(context)
  const budgets = read('docs/adr/' + context)
  for (const limit of ['7_000', '8_000', '373_000', '8_500', '459_000', '144_500', '376_000'])
    expect(budgets).toContain(limit)
})

it('documents variant, channels, and calibrated protocol behavior in both guides and detail pages', () => {
  for (const file of readmes) {
    const guide = read(file)
    expect(guide).toContain('variant')
    expect(guide).toContain('`base`')
    expect(guide).toContain('`coordination`')
    expect(guide).toContain('`sizing`')
    expect(guide).toContain('channels')
    expect(guide).toContain('defaultWorkspaceMode')
    expect(guide).toContain('maxLiveWorkers')
    expect(guide).toContain('workspace: "inherit"')
    expect(guide).toContain('`stopped`')
    expect(guide).toContain('swarm_wait')
    expect(guide).toContain('@#main')
    expect(guide).toContain('to: ["@coordinator"]')
    expect(guide).toContain('to: []')
    expect(guide).toContain('group:dev')
    expect(guide).toContain('paths: ["."]')
    expect(guide).not.toMatch(/falls back to a private copy|回退到私有副本/)
  }
  for (const file of ['docs/DETAIL.md', 'docs/DETAIL.zh.md']) {
    const detail = read(file)
    expect(detail).toContain('variant')
    expect(detail).toContain('`sizing`')
    expect(detail).toContain('channels')
    expect(detail).toContain('workspace: "inherit"')
  }
})

it('documents /swarmit settings, two-tier config semantics, --patch refusal, and uninstall cleanup in bilingual guides and command locales', () => {
  for (const file of readmes) {
    const guide = read(file)
    const callout = guide
      .split('\n')
      .find(
        (line) =>
          line.startsWith('> **Why `/swarmit`?') || line.startsWith('> **为什么叫 `/swarmit`？'),
      )
    expect(callout, file).toBeTruthy()
    for (const configToken of [
      'enabled',
      'dataDir',
      'maxLiveWorkers',
      'defaultWorkspaceMode',
      'channels',
      'variant',
      '/swarmit settings',
    ]) {
      expect(callout, `${file} callout should stay free of ${configToken}`).not.toContain(
        configToken,
      )
    }
  }

  for (const [file, required] of [
    [
      'README.md',
      [
        '/swarmit settings',
        '[goal | settings]',
        'Live-applied',
        'Activation-scoped',
        '`1`–`32` (`8`)',
        'cordis.patch.yml',
        '--patch',
        'Reset',
        'Save',
        'id: swarmbeat',
        '$DSH_HOME/profiles/<name>/cordis.patch.yml',
        '$DSH_HOME/cordis.patch.yml',
        '$DSH_HOME/agy-swarm/',
        'SettingsForms',
        'autoGenerate: true',
        'ctx.configForms',
        'do not yet render `autoGenerate` schema forms',
      ],
    ],
    [
      'README.zh.md',
      [
        '/swarmit settings',
        '[goal | settings]',
        '即时生效',
        '激活时锁定',
        '`1`–`32`（默认 `8`）',
        'cordis.patch.yml',
        '--patch',
        '重置',
        '保存',
        'id: swarmbeat',
        '$DSH_HOME/profiles/<name>/cordis.patch.yml',
        '$DSH_HOME/cordis.patch.yml',
        '$DSH_HOME/agy-swarm/',
        'SettingsForms',
        'autoGenerate: true',
        'ctx.configForms',
        '尚未渲染 `autoGenerate` 模式表单',
      ],
    ],
    [
      'docs/DETAIL.md',
      [
        '/swarmit settings',
        'Live-applied',
        'Activation-scoped',
        'cordis.patch.yml',
        '--patch',
        'Reset',
        'Save',
        'id: swarmbeat',
        '$DSH_HOME/profiles/<name>/cordis.patch.yml',
        '$DSH_HOME/cordis.patch.yml',
        '$DSH_HOME/agy-swarm/',
        'SettingsForms',
        'autoGenerate: true',
        'ctx.configForms',
        'do not yet render `autoGenerate` schema forms',
      ],
    ],
    [
      'docs/DETAIL.zh.md',
      [
        '/swarmit settings',
        '即时生效',
        '激活时锁定',
        'cordis.patch.yml',
        '--patch',
        '重置',
        '保存',
        'id: swarmbeat',
        '$DSH_HOME/profiles/<name>/cordis.patch.yml',
        '$DSH_HOME/cordis.patch.yml',
        '$DSH_HOME/agy-swarm/',
        'SettingsForms',
        'autoGenerate: true',
        'ctx.configForms',
        '尚未渲染 `autoGenerate` 模式表单',
      ],
    ],
  ] as const) {
    const content = read(file)
    for (const token of required) {
      expect(content, `${file} missing ${token}`).toContain(token)
    }
    for (const staleClaim of [
      'built-in **Plugins** settings page',
      'built-in plugin settings',
      'reset SwarmBeat in DSH plugin settings',
      'stay synced with DSH plugin settings',
      '内置的「插件」设置页',
      '内置插件设置同步',
      '在 DSH 插件设置中重置',
    ]) {
      expect(content, `${file} should not contain stale claim: ${staleClaim}`).not.toContain(
        staleClaim,
      )
    }
  }

  const adr0024 = read('docs/adr/0024-in-chat-settings-and-volatile-profile-config.md')
  for (const token of [
    'autoGenerate: true',
    'ctx.configForms',
    '0.2.2-rc.5',
    '0.3.0-rc.2',
    'do not yet render `autoGenerate` schema forms',
    'test:pack-smoke',
    'test:desktop',
    'test-install-sources.ts',
  ]) {
    expect(adr0024, `ADR-0024 missing ${token}`).toContain(token)
  }
  for (const staleClaim of ["DSH's built-in plugin settings", 'local DSH checkout stops at']) {
    expect(adr0024, `ADR-0024 should not contain stale claim: ${staleClaim}`).not.toContain(
      staleClaim,
    )
  }

  for (const file of ['locale/commands/en.json', 'locale/commands/zh.json']) {
    const parsed = z
      .object({
        meta: z.object({
          title: z.string().min(1),
          description: z.string().min(1),
        }),
      })
      .parse(JSON.parse(read(file)))
    expect(parsed.meta.description, file).toContain('/swarmit settings')
    expect(parsed.meta.description, file).not.toContain('/beat')
  }
})

it('expands only the current release in both guides and preserves the visual archives', () => {
  const pkg = z
    .object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) })
    .parse(JSON.parse(read('package.json')))
  const visualShowcaseVersion = '0.3.0'
  const releasePrefix = `docs/images/releases/v${visualShowcaseVersion}/`
  const archiveImgPrefix = `images/releases/v${visualShowcaseVersion}/`
  const guides = [
    ['README.md', "## What's new", '## Choose your DSH version', '## Install', 'docs/releases.md'],
    ['README.zh.md', '## 版本新特性', '## 选择 DSH 版本', '## 安装', 'docs/releases.zh.md'],
  ] as const

  for (const [file, whatsNewHeading, compatibilityHeading, installHeading, archivePath] of guides) {
    const guide = read(file)
    const whatsNewIdx = guide.indexOf(whatsNewHeading)
    const compatibilityIdx = guide.indexOf(compatibilityHeading)
    const installIdx = guide.indexOf(installHeading)
    expect(whatsNewIdx, `${file} missing ${whatsNewHeading}`).toBeGreaterThan(-1)
    expect(compatibilityIdx, `${file} ordering vs compatibility`).toBeGreaterThan(whatsNewIdx)
    expect(installIdx, `${file} ordering vs install`).toBeGreaterThan(compatibilityIdx)

    const releaseSection = guide.slice(whatsNewIdx, compatibilityIdx)
    const releases = [
      ...releaseSection.matchAll(
        /<details\b([^>]*)>\s*<summary>(.*?)<\/summary>([\s\S]*?)<\/details>/g,
      ),
    ]
    const expanded = releases.filter(([, attributes]) => /\bopen\b/.test(attributes ?? ''))
    expect(expanded, file).toHaveLength(1)
    expect(expanded[0], file).toBe(releases[0])
    expect(expanded[0]?.[2], file).toContain(`v${pkg.version}`)
    expect(expanded[0]?.[3], file).toContain(
      `](${archivePath}#v${pkg.version.replaceAll('.', '')})`,
    )
    expect(
      releases.slice(1).some(([, , title]) => title?.includes(`v${visualShowcaseVersion}`)),
      file,
    ).toBe(true)
    expect(releaseSection, `${file} missing v0.1.x milestones summary`).toContain('v0.1.x')
    expect(releaseSection, `${file} missing archive link`).toContain(`](${archivePath})`)

    const webpMatches = [
      ...releaseSection.matchAll(/src="(docs\/images\/releases\/[^"]+\.webp)"/g),
    ].map((match) => match[1] ?? '')
    const uniqueWebps = [...new Set(webpMatches)]
    expect(uniqueWebps.length, `${file} hero animated WebP`).toBeGreaterThanOrEqual(1)
    for (const webpPath of uniqueWebps) {
      expect(webpPath.startsWith(releasePrefix), `${file} -> ${webpPath}`).toBe(true)
      expect(existsSync(webpPath), webpPath).toBe(true)
      const bytes = readFileSync(webpPath)
      expect(bytes.length, `${webpPath} < 1 MiB`).toBeLessThan(1_048_576)
      expect(bytes.toString('ascii', 0, 4), webpPath).toBe('RIFF')
      expect(bytes.toString('ascii', 8, 12), webpPath).toBe('WEBP')
      expect(bytes.includes('ANIM'), webpPath).toBe(true)
    }

    const pngMatches = [
      ...releaseSection.matchAll(/src="(docs\/images\/releases\/[^"]+\.png)"/g),
    ].map((match) => match[1] ?? '')
    const uniqueReleasePngs = [...new Set(pngMatches)]
    expect(uniqueReleasePngs.length, `${file} release screenshots`).toBeGreaterThanOrEqual(4)
    for (const imgPath of uniqueReleasePngs) {
      expect(imgPath.startsWith(releasePrefix), `${file} -> ${imgPath}`).toBe(true)
      expect(existsSync(imgPath), imgPath).toBe(true)
      expect(readFileSync(imgPath).toString('ascii', 1, 4), imgPath).toBe('PNG')
    }

    const archiveContent = read(archivePath)
    expect(archiveContent.match(/^## v.+$/m)?.[0], archivePath).toBe(`## v${pkg.version}`)
    expect(archiveContent, `${archivePath} showcase`).toContain(`## v${visualShowcaseVersion}`)
    expect(archiveContent, `${archivePath} v0.1.9`).toContain('## v0.1.9')
    expect(archiveContent, `${archivePath} WebP`).toContain(
      `${archiveImgPrefix}plan-c-showcase.webp`,
    )
    const archivePngs = [...archiveContent.matchAll(/src="(images\/releases\/[^"]+\.png)"/g)].map(
      (match) => match[1] ?? '',
    )
    expect([...new Set(archivePngs)].length, `${archivePath} stills`).toBeGreaterThanOrEqual(5)
    for (const [, target] of archiveContent.matchAll(/(?:\]\(|(?:src|href)=")([^"?#)]+)/g)) {
      if (!target || target.startsWith('https://')) continue
      expect(existsSync(resolve(dirname(archivePath), target)), `${archivePath} -> ${target}`).toBe(
        true,
      )
    }
  }
})
