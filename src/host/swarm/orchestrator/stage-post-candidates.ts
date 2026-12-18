import {
  inferStageArtifactKind,
  isAllowedStageLoopbackUrl,
  normalizeStageLoopbackUrl,
  normalizeStageRelativePath,
  type StageArtifactKind,
} from '@shared'

export interface ExtractedStageCandidate {
  readonly rawTarget: string
  readonly title?: string
}

const OUTER_WRAPPERS: ReadonlyArray<readonly [string, string]> = [
  ['**', '**'],
  ['__', '__'],
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['<', '>'],
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['（', '）'],
  ['*', '*'],
  ['_', '_'],
]

const UNMATCHED_CLOSERS = new Map<string, string>([
  [')', '('],
  [']', '['],
  ['}', '{'],
  ['>', '<'],
  ['）', '（'],
])

export function isLeadingDoneBoardPost(text: string): boolean {
  const firstLine = (text.replace(/\r\n/gu, '\n').split('\n')[0] ?? '').trimStart()
  return /^(?:@[#a-zA-Z0-9][a-zA-Z0-9_-]*\s+)*\[done\](?=\s|$|[:.,;!?：，。、；！？（）])/iu.test(
    firstLine,
  )
}

function stripFencedCodeBlocks(text: string): string {
  const lines = text.replace(/\r\n/gu, '\n').split('\n')
  let activeFence: string | null = null
  const out: string[] = []
  for (const line of lines) {
    if (activeFence !== null) {
      const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/u.exec(line)
      const candidate = closeMatch?.[1]
      if (
        candidate !== undefined &&
        candidate[0] === activeFence[0] &&
        candidate.length >= activeFence.length
      ) {
        activeFence = null
      }
      continue
    }
    const openMatch = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)
    const fence = openMatch?.[1]
    if (
      fence !== undefined &&
      !(fence[0] === '`' && openMatch !== null && line.slice(openMatch[0].length).includes('`'))
    ) {
      activeFence = fence
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}

function cleanBareCandidateToken(rawToken: string): string {
  let token = rawToken.trim()
  let prev = ''
  while (token !== prev && token.length > 0) {
    prev = token
    for (const [open, close] of OUTER_WRAPPERS) {
      if (
        token.length >= open.length + close.length &&
        token.startsWith(open) &&
        token.endsWith(close)
      ) {
        token = token.slice(open.length, token.length - close.length).trim()
      }
    }
    token = token
      .replace(/^[("'<[*（【《「『]+/u, '')
      .replace(/[.,;:!?'"`*：，。、；！？）】》」』]+$/u, '')
    while (token.length > 0) {
      const opener = UNMATCHED_CLOSERS.get(token[token.length - 1]!)
      if (opener === undefined || token.includes(opener)) break
      token = token.slice(0, -1).replace(/[.,;:!?'"`*：，。、；！？）】》」』]+$/u, '')
    }
  }
  return token
}

export function extractStageCandidatesFromPost(text: string): readonly ExtractedStageCandidate[] {
  const candidates: ExtractedStageCandidate[] = []
  let remaining = stripFencedCodeBlocks(text).replace(
    /\[([^\]\n]+)\]\((?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))\)/gu,
    (_full, label: string, angledHref: string | undefined, plainHref: string | undefined) => {
      const rawTarget = cleanBareCandidateToken(angledHref ?? plainHref ?? '')
      const cleanedLabel = label.trim()
      if (rawTarget.length > 0) {
        candidates.push({
          rawTarget,
          ...(cleanedLabel.length > 0 && cleanedLabel !== rawTarget ? { title: cleanedLabel } : {}),
        })
      }
      return ' '
    },
  )
  remaining = remaining.replace(/`([^`\n]+)`/gu, (_full, inner: string) => {
    const trimmed = inner.trim()
    if (trimmed.length > 0 && !/\s/u.test(trimmed)) {
      candidates.push({ rawTarget: cleanBareCandidateToken(trimmed) })
    }
    return ' '
  })
  remaining = remaining.replace(
    /(^|[\s\p{P}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])(?:\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|_([^_\n]+)_)(?=$|[\s\p{P}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu,
    (
      _full,
      prefix: string,
      boldStar: string | undefined,
      boldUnder: string | undefined,
      italicStar: string | undefined,
      italicUnder: string | undefined,
    ) => {
      const inner = (boldStar ?? boldUnder ?? italicStar ?? italicUnder ?? '').trim()
      if (inner.length > 0 && !/\s/u.test(inner)) {
        candidates.push({ rawTarget: cleanBareCandidateToken(inner) })
      }
      return `${prefix} `
    },
  )
  for (const part of remaining.split(/[\s，。、：；！？（）【】《》「」『』]+/u)) {
    const cleaned = cleanBareCandidateToken(part)
    if (cleaned.length > 0) candidates.push({ rawTarget: cleaned })
  }
  return candidates
}

export function tryNormalizeLoopback(rawTarget: string): string | null {
  return isAllowedStageLoopbackUrl(rawTarget) ? normalizeStageLoopbackUrl(rawTarget) : null
}

export function tryNormalizeRelativeMediaPath(
  rawTarget: string,
): { readonly relPath: string; readonly kind: StageArtifactKind } | null {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(rawTarget)) return null
  try {
    const relPath = normalizeStageRelativePath(rawTarget)
    const kind = inferStageArtifactKind(relPath, false)
    return kind !== null && kind !== 'localhost' ? { relPath, kind } : null
  } catch {
    return null
  }
}
