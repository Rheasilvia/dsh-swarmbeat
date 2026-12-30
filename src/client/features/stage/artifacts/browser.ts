import { isExplicitStageArtifact, type StageArtifactView } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { leafDirectoryLabel, parentDirectoryOf } from './curation.ts'

export type StageScopeFilter = 'all' | 'delivered'
export type StageKindGroup = 'all' | 'images' | 'html' | '3d' | 'media' | 'docs' | 'code'

export interface StageBrowserFilter {
  readonly query: string
  readonly scope: StageScopeFilter
  readonly kindGroup: StageKindGroup
}

export interface StageDirectoryGroup {
  readonly dirPath: string
  readonly leafLabel: string
  readonly items: readonly StageArtifactView[]
  readonly explicitCount: number
}

export interface StageGroupedResult {
  readonly groups: readonly StageDirectoryGroup[]
  readonly matchedItems: readonly StageArtifactView[]
  readonly deliveredCount: number
  readonly matchedCount: number
}

export interface StageStepState {
  readonly items: readonly StageArtifactView[]
  readonly index: number
  readonly prevId: string | null
  readonly nextId: string | null
}

export const STAGE_BROWSER_AUTO_OPEN_COUNT = 12
export const STAGE_BROWSER_NARROW_PX = 760
export const INITIAL_FOLDER_ITEMS = 8
export const FOLDER_PAGE_STEP = 12

export const INITIAL_STAGE_BROWSER_FILTER: StageBrowserFilter = {
  query: '',
  scope: 'all',
  kindGroup: 'all',
}

export const STAGE_KIND_GROUP_OPTIONS: readonly {
  readonly id: StageKindGroup
  readonly labelKey: SwarmLocaleKey
}[] = [
  { id: 'all', labelKey: 'board.filterAll' },
  { id: 'images', labelKey: 'stage.browserKindImages' },
  { id: 'html', labelKey: 'stage.browserKindHtml' },
  { id: '3d', labelKey: 'stage.browserKind3d' },
  { id: 'media', labelKey: 'stage.browserKindMedia' },
  { id: 'docs', labelKey: 'stage.browserKindDocs' },
  { id: 'code', labelKey: 'stage.browserKindCode' },
]

export function matchesStageKindGroup(
  kind: StageArtifactView['kind'],
  group: StageKindGroup,
): boolean {
  if (group === 'all') return true
  if (group === 'images') return kind === 'image' || kind === 'svg'
  if (group === 'html') return kind === 'html' || kind === 'localhost'
  if (group === '3d') return kind === 'model3d'
  if (group === 'media') return kind === 'audio' || kind === 'video'
  if (group === 'code') return kind === 'code'
  return kind === 'markdown' || kind === 'pdf' || kind === 'data' || kind === 'mermaid'
}

export function compareStageBrowserArtifacts(
  left: StageArtifactView,
  right: StageArtifactView,
): number {
  const leftExp = isExplicitStageArtifact(left)
  const rightExp = isExplicitStageArtifact(right)
  if (leftExp !== rightExp) return leftExp ? -1 : 1
  const leftTime = Date.parse(left.updatedAt)
  const rightTime = Date.parse(right.updatedAt)
  if (!Number.isNaN(leftTime) && !Number.isNaN(rightTime) && leftTime !== rightTime) {
    return rightTime - leftTime
  }
  const byIso = right.updatedAt.localeCompare(left.updatedAt)
  if (byIso !== 0) return byIso
  if (right.seq !== left.seq) return right.seq - left.seq
  return left.title.localeCompare(right.title)
}

export function matchesStageBrowserQuery(
  artifact: StageArtifactView,
  filter: StageBrowserFilter,
): boolean {
  if (filter.scope === 'delivered' && !isExplicitStageArtifact(artifact)) return false
  if (!matchesStageKindGroup(artifact.kind, filter.kindGroup)) return false
  const needle = filter.query.trim().toLowerCase()
  if (needle.length === 0) return true
  const seqStr = String(artifact.seq)
  return (
    artifact.title.toLowerCase().includes(needle) ||
    artifact.target.toLowerCase().includes(needle) ||
    artifact.member.toLowerCase().includes(needle) ||
    seqStr.includes(needle) ||
    `#${seqStr}`.includes(needle)
  )
}

export function groupStageArtifacts(
  artifacts: readonly StageArtifactView[],
  filter: StageBrowserFilter,
): StageGroupedResult {
  const deliveredCount = artifacts.filter((item) => isExplicitStageArtifact(item)).length
  const map = new Map<string, StageArtifactView[]>()
  let matchedCount = 0

  for (const item of artifacts) {
    if (!matchesStageBrowserQuery(item, filter)) continue
    matchedCount += 1
    const dir = parentDirectoryOf(item.target)
    const list = map.get(dir)
    if (list !== undefined) list.push(item)
    else map.set(dir, [item])
  }

  const groups: StageDirectoryGroup[] = [...map.entries()].map(([dirPath, items]) => {
    const sorted = [...items].sort(compareStageBrowserArtifacts)
    return {
      dirPath,
      leafLabel: leafDirectoryLabel(sorted[0]?.target ?? dirPath),
      items: sorted,
      explicitCount: sorted.filter((entry) => isExplicitStageArtifact(entry)).length,
    }
  })

  groups.sort((left, right) => {
    if (left.explicitCount > 0 !== right.explicitCount > 0) {
      return left.explicitCount > 0 ? -1 : 1
    }
    return left.dirPath.localeCompare(right.dirPath)
  })

  return {
    groups,
    matchedItems: groups.flatMap((group) => group.items),
    deliveredCount,
    matchedCount,
  }
}

export function listStageSiblings(
  artifacts: readonly StageArtifactView[],
  active: StageArtifactView,
): readonly StageArtifactView[] {
  const dir = parentDirectoryOf(active.target)
  return artifacts
    .filter((item) => parentDirectoryOf(item.target) === dir)
    .sort(compareStageBrowserArtifacts)
}

export function resolveDefaultExpandedDirs(
  groups: readonly StageDirectoryGroup[],
  activeDirPath: string,
  hasQuery: boolean,
): ReadonlySet<string> {
  if (hasQuery) return new Set(groups.map((group) => group.dirPath))
  const expanded = new Set<string>()
  const first = groups[0]
  if (first !== undefined) expanded.add(first.dirPath)
  if (groups.some((group) => group.dirPath === activeDirPath)) expanded.add(activeDirPath)
  return expanded
}

export function resolveStageStepState(
  artifacts: readonly StageArtifactView[],
  filteredItems: readonly StageArtifactView[],
  activeId: string,
): StageStepState {
  const inFiltered = filteredItems.some((item) => item.id === activeId)
  const items = inFiltered ? filteredItems : artifacts
  const rawIdx = items.findIndex((item) => item.id === activeId)
  const index = rawIdx >= 0 ? rawIdx : 0
  if (items.length <= 1) {
    return { items, index, prevId: null, nextId: null }
  }
  const prevId = items[(index - 1 + items.length) % items.length]?.id ?? null
  const nextId = items[(index + 1) % items.length]?.id ?? null
  return { items, index, prevId, nextId }
}

export function preferredStageScrollBehavior(): ScrollBehavior {
  return typeof globalThis.matchMedia === 'function' &&
    globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth'
}
