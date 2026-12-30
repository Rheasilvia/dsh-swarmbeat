import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  canStageArtifact,
  createStageArtifactDedupeKey,
  inferStageArtifactKind,
  isAllowedStageLoopbackUrl,
  isExplicitStageArtifact,
  isPassiveIgnoredStageTarget,
  isPassiveWatchStageKind,
  normalizeStageLoopbackUrl,
  normalizeStageRelativePath,
  ROLE_CAPABILITIES,
  STAGE_ARTIFACT_KINDS,
  StageArtifactKindSchema,
  StageArtifactViewSchema,
  StageSnapshotSchema,
  SwarmMultiplexedSseFrameSchema,
  SwarmSseFrameSchema,
  type StageArtifactKind,
  type StageArtifactView,
  type StageSnapshot,
} from '@shared'

describe('stage artifacts', () => {
  it('keeps the public artifact kind schema aligned with the type', () => {
    expect(STAGE_ARTIFACT_KINDS).toEqual([
      'image',
      'svg',
      'audio',
      'video',
      'model3d',
      'html',
      'localhost',
      'pdf',
      'markdown',
      'data',
      'mermaid',
      'code',
    ])
    expectTypeOf<StageArtifactKind>().toEqualTypeOf<
      | 'image'
      | 'svg'
      | 'audio'
      | 'video'
      | 'model3d'
      | 'html'
      | 'localhost'
      | 'pdf'
      | 'markdown'
      | 'data'
      | 'mermaid'
      | 'code'
    >()
  })

  it('allows coordinators and ordinary workers to publish artifacts', () => {
    expect(ROLE_CAPABILITIES.coordinator.canStageArtifact).toBe(true)
    expect(ROLE_CAPABILITIES.worker.canStageArtifact).toBe(true)
    expect(ROLE_CAPABILITIES.monitor.canStageArtifact).toBe(false)
    expect(ROLE_CAPABILITIES.narrator.canStageArtifact).toBe(false)
    expect(canStageArtifact({ name: 'coordinator', role: 'coordinator' })).toBe(true)
    expect(canStageArtifact({ name: 'alpha', role: 'worker' })).toBe(true)
    expect(canStageArtifact({ name: 'monitor', role: 'worker' })).toBe(false)
    expect(canStageArtifact({ name: 'narrator-1', role: 'worker' })).toBe(false)
    expect(canStageArtifact(null)).toBe(false)
  })

  it('accepts HTTP loopback URLs and preserves normalized paths', () => {
    expect(isAllowedStageLoopbackUrl('http://localhost:5173')).toBe(true)
    expect(isAllowedStageLoopbackUrl('http://127.0.0.1:8080/preview?x=1')).toBe(true)
    expect(isAllowedStageLoopbackUrl('http://[::1]:3000/app')).toBe(true)
    expect(normalizeStageLoopbackUrl('  HTTP://LOCALHOST:5173/  ')).toBe('http://localhost:5173')
    expect(normalizeStageLoopbackUrl('http://127.0.0.1:4000/demo/')).toBe(
      'http://127.0.0.1:4000/demo/',
    )
    expect(normalizeStageLoopbackUrl('http://[::1]:3000')).toBe('http://[::1]:3000')
  })

  it.each([1, 65535])('accepts loopback port %i at the allowed boundary', (port) => {
    const url = 'http://localhost:' + String(port)
    expect(isAllowedStageLoopbackUrl(url)).toBe(true)
    expect(normalizeStageLoopbackUrl(url)).toBe(url)
  })

  it('rejects non-loopback origins, invalid schemes and out-of-range ports', () => {
    for (const badUrl of [
      '',
      'http://localhost',
      'https://localhost:5173',
      'https://example.com',
      'http://192.168.1.5:5173',
      'http://user@localhost:5173',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'http://localhost:0',
      'http://localhost:65536',
      'http://localhost:99999',
    ]) {
      expect(isAllowedStageLoopbackUrl(badUrl), badUrl).toBe(false)
      expect(() => normalizeStageLoopbackUrl(badUrl)).toThrow()
    }
  })

  it('normalizes relative paths and rejects traversal and control characters', () => {
    expect(normalizeStageRelativePath('./dist\\particle-nebula.html')).toBe(
      'dist/particle-nebula.html',
    )
    for (const badPath of [
      '',
      '../secret.html',
      'dist/../../secret.html',
      '/etc/passwd',
      'C:\\temp\\demo.html',
      '//server/share/demo.html',
      'http://localhost:5173',
      './C:/Windows/win.ini',
      './http://localhost:5173',
      'sub/secret.txt:.png',
      'CON.png',
      'sub/NUL.html',
      'sub/com1.txt',
      'sub/file. ',
      'sub/file.',
      'a\nb.png',
    ]) {
      expect(() => normalizeStageRelativePath(badPath), badPath).toThrow()
    }
    expect(normalizeStageRelativePath('.hidden/app.html')).toBe('.hidden/app.html')
  })

  it('derives the kind from the file extension or loopback flag', () => {
    expect(inferStageArtifactKind('dist/scene.png')).toBe('image')
    expect(inferStageArtifactKind('icons/orbit.svg')).toBe('svg')
    expect(inferStageArtifactKind('media/synth.wav')).toBe('audio')
    expect(inferStageArtifactKind('media/clip.mp4')).toBe('video')
    expect(inferStageArtifactKind('models/prism.glb')).toBe('model3d')
    expect(inferStageArtifactKind('models/mesh.obj')).toBe('model3d')
    expect(inferStageArtifactKind('models/part.stl')).toBe('model3d')
    expect(inferStageArtifactKind('dist/canvas.html')).toBe('html')
    expect(inferStageArtifactKind('docs/spec.pdf')).toBe('pdf')
    expect(inferStageArtifactKind('docs/report.md')).toBe('markdown')
    expect(inferStageArtifactKind('docs/notes.markdown')).toBe('markdown')
    expect(inferStageArtifactKind('data/metrics.csv')).toBe('data')
    expect(inferStageArtifactKind('data/metrics.tsv')).toBe('data')
    expect(inferStageArtifactKind('data/summary.json')).toBe('data')
    expect(inferStageArtifactKind('diagrams/arch.mmd')).toBe('mermaid')
    expect(inferStageArtifactKind('diagrams/flow.mermaid')).toBe('mermaid')
    for (const codePath of [
      'src/app.ts',
      'src/App.tsx',
      'src/mod.mts',
      'src/mod.cts',
      'src/index.js',
      'src/view.jsx',
      'src/esm.mjs',
      'src/cjs.cjs',
      'scripts/run.py',
      'cmd/main.go',
      'src/lib.rs',
      'src/Main.java',
      'src/Main.kt',
      'native/a.c',
      'native/a.cc',
      'native/a.cpp',
      'native/a.h',
      'native/a.hpp',
      'src/Program.cs',
      'lib/app.rb',
      'web/index.php',
      'ios/App.swift',
      'bin/build.sh',
      'bin/setup.bash',
      'bin/env.zsh',
      'db/schema.sql',
      'styles/app.css',
      'styles/theme.scss',
      'styles/base.less',
      'config/site.xml',
      'config/ci.yaml',
      'config/app.yml',
      'Cargo.toml',
      'config/app.ini',
      '.env',
      'config/.env',
      '.dockerfile',
      'docker/app.dockerfile',
      'api/schema.graphql',
      'proto/service.proto',
      'ui/Panel.vue',
      'ui/Widget.svelte',
      'patches/fix.diff',
      'patches/review.patch',
      'SRC/UPPER.TS',
      'PATCHES/UPPER.DIFF',
    ]) {
      expect(inferStageArtifactKind(codePath), codePath).toBe('code')
    }
    expect(inferStageArtifactKind('http://localhost:5173', true)).toBe('localhost')
    expect(inferStageArtifactKind('notes/readme.txt')).toBeNull()
    expect(inferStageArtifactKind('Dockerfile')).toBeNull()
  })

  it('limits passive discovery to supported visual kinds', () => {
    expect(isPassiveWatchStageKind('image')).toBe(true)
    expect(isPassiveWatchStageKind('model3d')).toBe(true)
    expect(isPassiveWatchStageKind('html')).toBe(true)
    expect(isPassiveWatchStageKind('pdf')).toBe(false)
    expect(isPassiveWatchStageKind('markdown')).toBe(false)
    expect(isPassiveWatchStageKind('data')).toBe(false)
    expect(isPassiveWatchStageKind('mermaid')).toBe(false)
    expect(isPassiveWatchStageKind('code')).toBe(false)
    expect(isPassiveWatchStageKind('localhost')).toBe(false)
    expect(isPassiveWatchStageKind(null)).toBe(false)
  })

  it('deduplicates normalized targets only inside the same workspace', () => {
    const keyA = createStageArtifactDedupeKey('share:@webgl', './dist/Nebula.html')
    const keyB = createStageArtifactDedupeKey('SHARE:@webgl', 'dist/Nebula.html')
    const keyC = createStageArtifactDedupeKey('share:@other', 'dist/Nebula.html')
    expect(keyA).toBe('share:@webgl:dist/Nebula.html')
    expect(keyA).toBe(keyB)
    expect(keyA).not.toBe(keyC)
  })

  const validArtifact: StageArtifactView = {
    id: 'art-1',
    dedupeKey: 'share:@webgl:dist/Nebula.html',
    member: 'webgl',
    workspaceMode: 'share',
    target: 'dist/Nebula.html',
    title: 'Particle Nebula',
    kind: 'html',
    revision: 2,
    seq: 7,
    updatedAt: '2026-12-18T08:00:00.000Z',
    workspaceReleased: false,
  }

  const snapshot: StageSnapshot = {
    swarmId: 'swarm-1',
    head: 7,
    artifacts: [validArtifact],
  }

  it('accepts only optional non-negative integer versions in Stage snapshots', () => {
    expect(StageSnapshotSchema.parse(snapshot)).toEqual(snapshot)
    expect(StageSnapshotSchema.parse({ ...snapshot, stageVersion: 0 }).stageVersion).toBe(0)
    expect(StageSnapshotSchema.parse({ ...snapshot, stageVersion: 5 }).stageVersion).toBe(5)
    expect(StageSnapshotSchema.safeParse({ ...snapshot, stageVersion: -1 }).success).toBe(false)
    expect(StageSnapshotSchema.safeParse({ ...snapshot, stageVersion: 1.5 }).success).toBe(false)
  })

  it('carries a Stage snapshot on single and multiplexed streams', () => {
    expect(SwarmSseFrameSchema.safeParse({ event: 'stage', data: snapshot }).success).toBe(true)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'stage',
        swarmId: 'swarm-1',
        data: snapshot,
      }).success,
    ).toBe(true)
  })

  it('validates missing files and explicit publication flags', () => {
    expect(StageArtifactKindSchema.parse('model3d')).toBe('model3d')
    expect(StageArtifactKindSchema.parse('code')).toBe('code')
    expect(StageArtifactViewSchema.parse(validArtifact)).toEqual(validArtifact)
    expect(StageArtifactViewSchema.safeParse({ ...validArtifact, kind: 'unknown' }).success).toBe(
      false,
    )
    const explicitMissingArtifact: StageArtifactView = {
      ...validArtifact,
      source: 'refresh',
      explicit: true,
      fileMissing: true,
    }
    expect(StageArtifactViewSchema.parse(explicitMissingArtifact)).toEqual(explicitMissingArtifact)
    expect(StageArtifactViewSchema.safeParse({ ...validArtifact, explicit: 'yes' }).success).toBe(
      false,
    )
    expect(StageArtifactViewSchema.safeParse({ ...validArtifact, fileMissing: 1 }).success).toBe(
      false,
    )
  })

  it('prefers the explicit flag over the publication source', () => {
    expect(isExplicitStageArtifact({ explicit: true, source: 'refresh' })).toBe(true)
    expect(isExplicitStageArtifact({ explicit: true, source: 'discovery' })).toBe(true)
    expect(isExplicitStageArtifact({ explicit: false, source: 'publish' })).toBe(false)
    expect(isExplicitStageArtifact({ source: 'publish' })).toBe(true)
    expect(isExplicitStageArtifact({ source: 'refresh' })).toBe(false)
    expect(isExplicitStageArtifact({ source: 'discovery' })).toBe(false)
    expect(isExplicitStageArtifact({})).toBe(false)
  })

  it('excludes hidden, temporary and cached paths while keeping similar legitimate names', () => {
    expect(isPassiveIgnoredStageTarget('SwarmBeat-Case/Bow/.capture/review.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('.hidden.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/reference/mood.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/Downloads/input.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/tmp/scratch.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/stage_v1_tmp/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/stage-tmp/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/cache/a.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/caches/a.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/scratch/a.webp')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/ocr_cache/a.webp')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/img-cache/a.png')).toBe(true)
    expect(
      isPassiveIgnoredStageTarget('参考小说/原文摘存/截图缓存/上朝第一天吃瓜/第005章_12.webp'),
    ).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/图片缓存/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/缓存/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/临时/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/临时截图/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/草稿临时/frame.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/截图缓存', true)).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/stage_placeholder_shots/001.png')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/renders/stage_corrupt_after.html')).toBe(true)
    expect(isPassiveIgnoredStageTarget('work/stage_placeholder_shots', true)).toBe(true)
    expect(isPassiveIgnoredStageTarget('缓存架构设计/arch.png')).toBe(false)
    expect(isPassiveIgnoredStageTarget('deliverables/final.png')).toBe(false)
    expect(isPassiveIgnoredStageTarget('renders/hero.webp')).toBe(false)
    expect(isPassiveIgnoredStageTarget('studio/previews/collector/before_after.png')).toBe(false)
    expect(isPassiveIgnoredStageTarget('studio/exports/CollectorStage.html')).toBe(false)
  })
})
