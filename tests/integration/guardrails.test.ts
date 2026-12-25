import { describe, expect, it } from 'vitest'
import {
  auditClientCssSource,
  auditClientStyleImports,
  auditClientStyles,
} from '@scripts/verify-client-styles'

describe('client style engineering guardrails', () => {
  it('fails when primitives.module.css or tokens.module.css is imported after local CSS Modules', () => {
    const primitivesAfterLocal = [
      "import css from './ExampleCard.module.css'",
      "import primitives from '@client/components/primitives.module.css'",
    ].join('\n')
    const primViolations = auditClientStyleImports(
      'src/client/features/board/ExampleCard.tsx',
      primitivesAfterLocal,
    )
    expect(primViolations).toHaveLength(1)
    expect(primViolations[0]?.rule).toBe('shared-css-before-local')
    expect(primViolations[0]?.detail).toContain('@client/components/primitives.module.css')

    const tokensAfterLocal = [
      "import css from './BoardMarkdown.module.css'",
      "import tokensCss from './tokens.module.css'",
    ].join('\n')
    const tokenViolations = auditClientStyleImports(
      'src/client/components/BoardMarkdown.tsx',
      tokensAfterLocal,
    )
    expect(tokenViolations).toHaveLength(1)
    expect(tokenViolations[0]?.rule).toBe('shared-css-before-local')
    expect(tokenViolations[0]?.detail).toContain('./tokens.module.css')

    const canonical = [
      "import tokensCss from '@client/components/tokens.module.css'",
      "import primitives from '@client/components/primitives.module.css'",
      "import css from './ExampleCard.module.css'",
    ].join('\n')
    expect(auditClientStyleImports('src/client/features/board/ExampleCard.tsx', canonical)).toEqual(
      [],
    )
  })

  it('fails on CSS composes: and pure duplicate primitive utility blocks', () => {
    const composesCss = `.card {\n  composes: row from '@client/components/primitives.module.css';\n}\n`
    const composesViolations = auditClientCssSource(
      'src/client/features/board/ExampleCard.module.css',
      composesCss,
    )
    expect(composesViolations).toHaveLength(1)
    expect(composesViolations[0]?.rule).toBe('no-css-composes')
    expect(composesViolations[0]?.detail).toContain('cx()')

    const duplicateEllipsisCss = [
      '.switcherTitle {',
      '  overflow: hidden;',
      '  text-overflow: ellipsis;',
      '  white-space: nowrap;',
      '}',
      '.headerRow {',
      '  display: flex;',
      '  align-items: center;',
      '}',
      '.customRow {',
      '  display: flex;',
      '  align-items: center;',
      '  gap: 8px;',
      '}',
      '.seqJumpButton:focus-visible {',
      '  outline: 2px solid var(--swarm-accent);',
      '  outline-offset: 2px;',
      '}',
      '.segment:focus-within {',
      '  outline: 2px solid var(--swarm-accent);',
      '  outline-offset: 1px;',
      '}',
      '.title:focus-visible::after {',
      '  outline: 2px solid var(--swarm-accent);',
      '  outline-offset: -2px;',
      '}',
    ].join('\n')
    const dupViolations = auditClientCssSource(
      'src/client/features/board/StageTabBar.module.css',
      duplicateEllipsisCss,
    )
    expect(dupViolations.map((v) => v.rule)).toEqual([
      'duplicate-primitive-rule',
      'duplicate-primitive-rule',
      'duplicate-primitive-rule',
    ])
    expect(dupViolations[0]?.detail).toContain('primitives["ellipsis"]')
    expect(dupViolations[1]?.detail).toContain('primitives["row"]')
    expect(dupViolations[2]?.detail).toContain('primitives["focusRing"]')
  })

  it('passes cleanly across the live repository', () => {
    const result = auditClientStyles(process.cwd())
    expect(result.tsChecked).toBeGreaterThan(0)
    expect(result.cssChecked).toBeGreaterThan(0)
    expect(result.violations).toEqual([])
  })
})
