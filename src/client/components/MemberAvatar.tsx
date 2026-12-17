import { useLayoutEffect, type CSSProperties } from 'react'
import { colorScaleForMember, type MemberDisplayRole } from '@client/domain/member-display'
import { cx } from './class-names.ts'
import coordinatorSvg from './icons/bee-coordinator.svg?raw'
import monitorSvg from './icons/bee-monitor.svg?raw'
import narratorSvg from './icons/bee-narrator.svg?raw'
import verifierSvg from './icons/bee-verifier.svg?raw'
import workerSvg from './icons/bee-worker.svg?raw'
import primitives from './primitives.module.css'
import tokensCss from './tokens.module.css'
import css from './MemberAvatar.module.css'

export interface MemberAvatarProps {
  readonly memberRole: MemberDisplayRole
  readonly name: string
  readonly size?: number
  readonly killed?: boolean
}

export interface MemberAvatarSvgProps {
  readonly memberRole: MemberDisplayRole
  readonly name: string
  readonly x: number
  readonly y: number
  readonly size: number
  readonly killed?: boolean
}

export interface MemberIdentityTagProps {
  readonly memberRole: MemberDisplayRole
  readonly name: string
  readonly size?: number
  readonly killed?: boolean
}

const SVG_NS = 'http://www.w3.org/2000/svg'

const SPRITE_ROLES: readonly MemberDisplayRole[] = [
  'coordinator',
  'worker',
  'verifier',
  'monitor',
  'narrator',
]

const ROLE_RAW_SVGS: Readonly<Record<MemberDisplayRole, string>> = {
  coordinator: coordinatorSvg,
  worker: workerSvg,
  verifier: verifierSvg,
  monitor: monitorSvg,
  narrator: narratorSvg,
}

interface SpriteHostEntry {
  readonly element: SVGSVGElement
  refCount: number
}

const spriteHosts = new WeakMap<Document, SpriteHostEntry>()

function symbolIdForRole(memberRole: MemberDisplayRole): string {
  return `swarmbeat-bee-${memberRole}`
}

function createSpriteHostElement(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.style.position = 'absolute'
  svg.style.width = '0'
  svg.style.height = '0'
  svg.style.overflow = 'hidden'
  svg.style.pointerEvents = 'none'

  const defs = doc.createElementNS(SVG_NS, 'defs')
  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser()
    for (const memberRole of SPRITE_ROLES) {
      const parsed = parser.parseFromString(ROLE_RAW_SVGS[memberRole], 'image/svg+xml')
      const svgRoot = parsed.documentElement
      const symbol = doc.createElementNS(SVG_NS, 'symbol')
      symbol.setAttribute('id', symbolIdForRole(memberRole))
      symbol.setAttribute('viewBox', svgRoot.getAttribute('viewBox') ?? '0 0 100 100')
      for (const child of Array.from(svgRoot.children)) {
        const tag = child.tagName.toLowerCase()
        if (tag === 'title' || tag === 'style') continue
        symbol.appendChild(doc.importNode(child, true))
      }
      defs.appendChild(symbol)
    }
  }
  svg.appendChild(defs)
  return svg
}

function acquireSpriteHost(doc: Document): (() => void) | undefined {
  if (doc.body === null) return undefined
  const existing = spriteHosts.get(doc)
  if (existing !== undefined) {
    existing.refCount += 1
    if (!existing.element.isConnected) {
      doc.body.appendChild(existing.element)
    }
    return () => releaseSpriteHost(doc, existing)
  }
  const element = createSpriteHostElement(doc)
  const entry: SpriteHostEntry = { element, refCount: 1 }
  spriteHosts.set(doc, entry)
  doc.body.appendChild(element)
  return () => releaseSpriteHost(doc, entry)
}

function releaseSpriteHost(doc: Document, entry: SpriteHostEntry): void {
  entry.refCount -= 1
  if (entry.refCount <= 0) {
    entry.element.remove()
    if (spriteHosts.get(doc) === entry) {
      spriteHosts.delete(doc)
    }
  }
}

function useBeeSpriteSheet(): void {
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return undefined
    return acquireSpriteHost(document)
  }, [])
}

export function MemberAvatar({ memberRole, name, size = 20, killed = false }: MemberAvatarProps) {
  useBeeSpriteSheet()
  const scale = colorScaleForMember(name)
  const href = `#${symbolIdForRole(memberRole)}`
  const tagBarHeight = Math.max(10, Math.round(size * 0.65))
  const rootStyle = {
    '--bee-accent': scale.accent,
    '--bee-tint-bg': scale.tintBg,
    '--bee-tint-border': scale.tintBorder,
    '--avatar-tag-h': `${String(tagBarHeight)}px`,
  } as CSSProperties

  return (
    <span
      className={cx(
        tokensCss['swarmTokens'],
        primitives['inlineRow'],
        primitives['shrink0'],
        css['wrap'],
        killed ? css['killed'] : undefined,
      )}
      style={rootStyle}
      data-member-role={memberRole}
      data-killed={killed ? 'true' : undefined}
      aria-hidden="true"
    >
      <span className={css['tagBar']} />
      <svg width={size} height={size} viewBox="0 0 100 100" className={css['svg']}>
        <use href={href} x={0} y={0} width={100} height={100} />
      </svg>
    </span>
  )
}

export function MemberAvatarSvg({
  memberRole,
  name,
  x,
  y,
  size,
  killed = false,
}: MemberAvatarSvgProps) {
  useBeeSpriteSheet()
  const scale = colorScaleForMember(name)
  const href = `#${symbolIdForRole(memberRole)}`
  const svgStyle = {
    '--bee-accent': scale.accent,
  } as CSSProperties

  return (
    <svg
      x={x}
      y={y}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      opacity={killed ? 0.45 : 1}
      className={cx(tokensCss['swarmTokens'], css['svg'], killed ? css['killed'] : undefined)}
      style={svgStyle}
      data-member-role={memberRole}
      data-killed={killed ? 'true' : undefined}
      aria-hidden="true"
    >
      <use href={href} x={0} y={0} width={100} height={100} />
    </svg>
  )
}

export function MemberIdentityTag({
  memberRole,
  name,
  size = 20,
  killed = false,
}: MemberIdentityTagProps) {
  const scale = colorScaleForMember(name)
  const tagStyle = {
    '--bee-accent': scale.accent,
    '--bee-tint-bg': scale.tintBg,
    '--bee-tint-border': scale.tintBorder,
  } as CSSProperties

  return (
    <span
      className={cx(
        tokensCss['swarmTokens'],
        primitives['pill'],
        css['identityTag'],
        killed ? css['killed'] : undefined,
      )}
      style={tagStyle}
      data-killed={killed ? 'true' : undefined}
    >
      <MemberAvatar memberRole={memberRole} name={name} size={size} killed={killed} />
      <span>{`@${name}`}</span>
    </span>
  )
}
