import type { StageArtifactKind, StageArtifactView, StageSnapshot } from '@shared'
import type { SwarmScenarioFixture } from '@fixtures/swarm-scenarios'

function isoAt(minuteOffset: number): string {
  return new Date(Date.UTC(2026, 11, 19, 10, 40, 0) + minuteOffset * 60_000).toISOString()
}

function makeArtifact(
  id: string,
  member: string,
  target: string,
  title: string,
  kind: StageArtifactKind,
  opts: {
    readonly source: 'publish' | 'refresh' | 'discovery'
    readonly explicit: boolean
    readonly revision: number
    readonly seq: number
    readonly minute: number
    readonly workspaceReleased?: boolean
    readonly fileMissing?: boolean
  },
): StageArtifactView {
  return {
    id,
    dedupeKey: `share:@${member}::${target}`,
    member,
    workspaceMode: member === 'verifier' ? 'inherit' : 'share',
    target,
    title,
    kind,
    source: opts.source,
    explicit: opts.explicit,
    revision: opts.revision,
    seq: opts.seq,
    updatedAt: isoAt(opts.minute),
    workspaceReleased: opts.workspaceReleased ?? false,
    ...(opts.fileMissing === true ? { fileMissing: true } : {}),
  }
}

function buildTurntableSet(
  key: 'col' | 'atl' | 'it7',
  dir: string,
  count: number,
  seq: number,
  baseMinute: number,
): StageArtifactView[] {
  return Array.from({ length: count }, (_, idx) => {
    const angle = (idx * 20) % 360
    const fileName =
      key === 'it7'
        ? `iter7_${String(angle).padStart(3, '0')}.png`
        : `Figure_${String(angle).padStart(3, '0')}.png`
    return makeArtifact(
      `atelier-tr-${key}-${String(idx)}`,
      'finisher',
      `${dir}/${fileName}`,
      fileName,
      'image',
      {
        source: idx % 3 === 0 ? 'refresh' : 'discovery',
        explicit: false,
        revision: idx % 3 === 0 ? 2 : 1,
        seq,
        minute: baseMinute + idx * 0.4,
      },
    )
  })
}

const STAGE_SCREEN_NAMES = [
  'desktop-compare.png',
  'desktop-after.png',
  'desktop-orbit.png',
  'desktop-back.png',
  'desktop-compat.png',
  'desktop-reduced-motion.png',
  'mobile-compare.png',
  'mobile-after.png',
  'mobile-320-compare.png',
  'error-state.png',
  'error-poster.png',
  'fallback-poster.jpg',
] as const

const COLLECTOR_PREVIEW_NAMES = [
  'hero.png',
  'front.png',
  'rear.png',
  'side.png',
  'back_detail.png',
  'crown_detail.png',
  'cuff.png',
  'portrait.png',
  'gem_macro.png',
] as const

const DOC_ITEMS: ReadonlyArray<readonly [string, StageArtifactKind, number]> = [
  ['REPORT.md', 'markdown', 7],
  ['ACCEPTANCE.md', 'markdown', 7],
  ['COLLECTOR_EDITION.md', 'markdown', 7],
  ['topology_metrics.csv', 'data', 4],
  ['prong_bounds.json', 'data', 4],
  ['pipeline.mmd', 'mermaid', 5],
  ['review_checklist.pdf', 'pdf', 7],
  ['orbit_turntable.mp4', 'video', 5],
  ['atelier_reveal.mp4', 'video', 6],
  ['stage_ambient.wav', 'audio', 5],
  ['turnaround_diagram.svg', 'svg', 4],
  ['renders_summary.json', 'data', 6],
]

export function buildAtelierStageSnapshot(fixture: SwarmScenarioFixture): StageSnapshot {
  const delivered: StageArtifactView[] = [
    makeArtifact(
      'atelier-before-after',
      'finisher',
      'studio/previews/collector/before_after.png',
      'Collector Edition — Before / After',
      'image',
      { source: 'publish', explicit: true, revision: 5, seq: 4, minute: 99 },
    ),
    makeArtifact(
      'atelier-hero',
      'finisher',
      'studio/previews/collector/hero_portrait.png',
      'Aurelia Hero Studio Render',
      'image',
      { source: 'publish', explicit: true, revision: 3, seq: 4, minute: 97 },
    ),
    makeArtifact(
      'atelier-macro',
      'finisher',
      'studio/previews/collector/jewelry_macro.png',
      'Sapphire & Gold Bevel Macro',
      'image',
      { source: 'refresh', explicit: true, revision: 2, seq: 4, minute: 95 },
    ),
    makeArtifact(
      'atelier-stage-html',
      'stage-maker',
      'studio/exports/CollectorStage.html',
      'Interactive Compare Stage',
      'html',
      { source: 'publish', explicit: true, revision: 12, seq: 5, minute: 93 },
    ),
    makeArtifact(
      'atelier-glb',
      'finisher',
      'studio/exports/Atelier.glb',
      'Atelier Sculpted Figure 3D',
      'model3d',
      { source: 'refresh', explicit: true, revision: 14, seq: 6, minute: 91 },
    ),
    makeArtifact(
      'atelier-draft-missing',
      'stage-maker',
      'studio/exports/DraftShowcase.html',
      'Draft Showcase (removed)',
      'html',
      { source: 'publish', explicit: true, revision: 1, seq: 2, minute: 40, fileMissing: true },
    ),
  ]

  const stageScreens = STAGE_SCREEN_NAMES.map((name, idx) =>
    makeArtifact(
      `atelier-scr-${String(idx)}`,
      'stage-maker',
      `studio/previews/stage/${name}`,
      name,
      'image',
      {
        source: 'discovery',
        explicit: false,
        revision: idx < 4 ? 3 : 1,
        seq: 5,
        minute: 55 + idx * 0.8,
      },
    ),
  )

  const collectorPreviews: StageArtifactView[] = [
    makeArtifact(
      'atelier-col-released',
      'finisher',
      'studio/previews/collector/isolated_cut.png',
      'isolated_cut.png',
      'image',
      {
        source: 'discovery',
        explicit: false,
        revision: 1,
        seq: 4,
        minute: 42,
        workspaceReleased: true,
      },
    ),
    ...COLLECTOR_PREVIEW_NAMES.map((name, idx) =>
      makeArtifact(
        `atelier-col-prev-${String(idx)}`,
        'finisher',
        `studio/previews/collector/${name}`,
        name,
        'image',
        {
          source: 'discovery',
          explicit: false,
          revision: idx === 8 ? 2 : 1,
          seq: 4,
          minute: 44 + idx * 0.9,
        },
      ),
    ),
  ]

  const docs = DOC_ITEMS.map(([name, kind, seq], idx) =>
    makeArtifact(
      `atelier-doc-${String(idx)}`,
      idx % 2 === 0 ? 'verifier' : 'stage-maker',
      `studio/docs/${name}`,
      name,
      kind,
      { source: 'discovery', explicit: false, revision: 1, seq, minute: 60 + idx * 1.1 },
    ),
  )

  return {
    swarmId: fixture.snapshot.swarmId,
    head: fixture.snapshot.head,
    artifacts: [
      ...delivered,
      ...stageScreens,
      ...collectorPreviews,
      ...buildTurntableSet('col', 'studio/checks/collector/renders', 18, 4, 20),
      ...buildTurntableSet('atl', 'studio/checks/atelier/renders_hires', 16, 6, 70),
      ...buildTurntableSet('it7', 'studio/checks/atelier/iter7', 14, 7, 82),
      ...docs,
    ],
  }
}
