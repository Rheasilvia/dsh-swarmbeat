import { describe, expect, it } from 'vitest'
import {
  auditClientCssSource,
  auditClientStyleImports,
  auditClientStyles,
} from '@scripts/verify-client-styles'
import {
  auditClientTests,
  auditClientTestSource,
  auditDataTestIdAttributes,
} from '@scripts/verify-client-tests'
import {
  auditCssImportPaths,
  auditImportPaths,
  auditTsImportPaths,
} from '@scripts/verify-import-paths'
import { auditNaming, checkDirectoryStutter } from '@scripts/verify-naming'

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
      'src/client/features/stage/StageTabBar.module.css',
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

  it('blocks direct --dsw-* tokens, raw visual colors outside tokens.module.css, and [data-testid] CSS selectors', () => {
    const violatingCss = [
      '.card[data-testid="panel"] {',
      '  background: var(--dsw-bg-primary);',
      '  color: #1f2937;',
      '  border-color: rgba(15, 23, 42, 0.2);',
      '  outline-color: oklch(0.62 0.14 250);',
      '}',
    ].join('\n')
    const violations = auditClientCssSource(
      'src/client/features/overview/ExampleCard.module.css',
      violatingCss,
    )
    expect(violations.map((v) => v.rule)).toEqual([
      'no-css-testid-selector',
      'no-direct-dsw-var',
      'no-raw-color-outside-tokens',
      'no-raw-color-outside-tokens',
      'no-raw-color-outside-tokens',
    ])

    const allowedMaskAndTokensCss = [
      '.fadeTrack {',
      '  color: var(--swarm-text);',
      '  background: color-mix(in srgb, var(--swarm-accent) 12%, transparent);',
      '  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 20px), transparent);',
      '  mask-image: linear-gradient(',
      '    to right,',
      '    transparent,',
      '    #000 18px,',
      '    #000000 calc(100% - 18px),',
      '    transparent',
      '  );',
      '}',
    ].join('\n')
    expect(
      auditClientCssSource('src/client/features/stage/Example.module.css', allowedMaskAndTokensCss),
    ).toEqual([])

    const tokensFileCss = [
      '.swarmTokens {',
      '  --swarm-surface: var(--dsw-bg-primary, light-dark(#ffffff, #14171c));',
      '  --swarm-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);',
      '}',
    ].join('\n')
    expect(auditClientCssSource('src/client/components/tokens.module.css', tokensFileCss)).toEqual(
      [],
    )

    const playgroundTestIdCss = `.shell [data-testid='demo'] { display: block; }\n`
    expect(
      auditClientCssSource('playground/src/Example.module.css', playgroundTestIdCss).map(
        (v) => v.rule,
      ),
    ).toEqual(['no-css-testid-selector'])
  })

  it('passes cleanly across the live repository', () => {
    const result = auditClientStyles(process.cwd())
    expect(result.tsChecked).toBeGreaterThan(0)
    expect(result.cssChecked).toBeGreaterThan(0)
    expect(result.violations).toEqual([])
  })
})

describe('client semantic testing and zero-testid guardrails', () => {
  it('blocks data-testid attributes, object keys, setAttribute, and dataset.testid in client and playground code', () => {
    const badTsx = [
      'export function Demo() {',
      '  const props = { "data-testid": "card" }',
      '  const bind = (el: HTMLElement) => {',
      '    el.setAttribute("data-testid", "node")',
      '    el.dataset.testid = "leaf"',
      '  }',
      '  return <div data-testid="root" {...props} ref={bind} />',
      '}',
    ].join('\n')
    const violations = auditDataTestIdAttributes('src/client/features/board/Demo.tsx', badTsx)
    expect(violations.map((v) => v.rule)).toEqual([
      'no-data-testid-attr',
      'no-data-testid-attr',
      'no-data-testid-attr',
      'no-data-testid-attr',
    ])

    const cleanTsx = [
      'export function Demo() {',
      '  return <section aria-label="Swarm board" data-stage-host="true" />',
      '}',
    ].join('\n')
    expect(auditDataTestIdAttributes('src/client/features/board/Demo.tsx', cleanTsx)).toEqual([])
  })

  it('blocks *ByTestId queries, data-testid strings, fireEvent keyboard/input, and interactive querySelector in tests', () => {
    const badRtlTest = [
      'const a = screen.getByTestId("board")',
      'const b = within(a).queryAllByTestId("row")',
      'const c = container.querySelector("[data-testid=\\"tab\\"]")',
      'const d = container.querySelector("button")',
      'const e = container.querySelectorAll("[role=\\"tab\\"]")',
      'fireEvent.keyDown(a, { key: "Enter" })',
      'fireEvent.input(a, { target: { value: "hi" } })',
      'export { a, b, c, d, e }',
    ].join('\n')
    const rtlViolations = auditClientTestSource('tests/client/example.test.tsx', badRtlTest, {
      enforceRtlDiscipline: true,
    })
    expect(rtlViolations.map((v) => v.rule)).toEqual([
      'no-testid-query',
      'no-testid-query',
      'no-interactive-query-selector',
      'no-testid-query',
      'no-interactive-query-selector',
      'no-interactive-query-selector',
      'no-fire-event-keyboard-or-input',
      'no-fire-event-keyboard-or-input',
    ])

    const badE2eTest = [
      'const panel = page.getByTestId("swarm-board")',
      'const tab = page.locator("[data-testid=\'stage-tab\']")',
      'export { panel, tab }',
    ].join('\n')
    expect(
      auditClientTestSource('tests/integration/web/run.ts', badE2eTest, {
        enforceRtlDiscipline: false,
      }).map((v) => v.rule),
    ).toEqual(['no-testid-query', 'no-testid-query'])

    const cleanRtlTest = [
      'const tab = screen.getByRole("tab", { name: "Stage" })',
      'const svg = container.querySelector("svg")',
      'const audio = container.querySelector("audio[data-artifact-id=\\"art-audio-a\\"]")',
      'const avatar = container.querySelector("[data-member-role]")',
      'expect(tab.closest("button")).toBeNull()',
      'fireEvent.pointerDown(svg, { button: 0, clientX: 10, clientY: 10 })',
      'fireEvent.change(screen.getByRole("slider", { name: "Timeline" }), { target: { value: "2" } })',
      'export { audio, avatar }',
    ].join('\n')
    expect(
      auditClientTestSource('tests/client/example.test.tsx', cleanRtlTest, {
        enforceRtlDiscipline: true,
      }),
    ).toEqual([])
  })

  it('passes cleanly across the live repository', () => {
    const result = auditClientTests(process.cwd())
    expect(result.sourceChecked).toBeGreaterThan(0)
    expect(result.testsChecked).toBeGreaterThan(0)
    expect(result.violations).toEqual([])
  })
})

describe('import path engineering guardrails', () => {
  it('blocks deep relative paths (including bare ../.., export from, dynamic import, and require)', () => {
    const badSource = [
      "import a from '../..'",
      "import b from '../../shared'",
      "export * from '../..'",
      "export const lazy = () => import('../../host')",
      "export const cjs = () => require('../../package.json')",
      'export const use = [a, b]',
    ].join('\n')
    const violations = auditTsImportPaths('src/host/swarm/orchestrator/example.ts', badSource)
    expect(violations).toHaveLength(5)
    expect(violations.every((v) => v.rule === 'no-deep-relative-import')).toBe(true)
    expect(violations[0]?.detail).toContain('@shared')

    expect(
      auditTsImportPaths(
        'src/host/adapter/adapter.ts',
        "import { lookupOptionalService } from '../dsh-compat.ts'\nexport { lookupOptionalService }\n",
      ),
    ).toEqual([])
  })

  it('blocks all parent relative paths (../ and ../../) in src/client/ and playground/ TS and CSS', () => {
    const clientBadTs = [
      "import primitives from '../components/primitives.module.css'",
      "import x from '..'",
      "export const lazy = () => import('../hooks/useCanvasViewport')",
      'export const use = [primitives, x]',
    ].join('\n')
    const tsViolations = auditTsImportPaths('src/client/features/session/Example.tsx', clientBadTs)
    expect(tsViolations).toHaveLength(3)
    expect(tsViolations.every((v) => v.rule === 'no-client-parent-relative-import')).toBe(true)
    expect(tsViolations[0]?.detail).toContain('@client/')

    const badCss = [
      "@import '../../components/tokens.module.css';",
      "@import '../components/primitives.module.css';",
      ".bg { background: url('../../assets/icon.svg'); }",
    ].join('\n')
    const cssViolations = auditCssImportPaths(
      'src/client/features/board/Example.module.css',
      badCss,
    )
    expect(cssViolations.map((v) => v.rule)).toEqual([
      'no-deep-relative-import',
      'no-client-parent-relative-import',
      'no-deep-relative-import',
    ])
  })

  it('passes cleanly across the live repository', () => {
    const result = auditImportPaths(process.cwd())
    expect(result.codeChecked).toBeGreaterThan(0)
    expect(result.cssChecked).toBeGreaterThan(0)
    expect(result.violations).toEqual([])
  })
})

describe('naming engineering guardrails', () => {
  it('blocks composite-directory token stutter while allowing compound domain nouns', () => {
    expect(
      checkDirectoryStutter(
        '/repo/src/client/state/board-sync/sync-store.ts',
        'src/client/state/board-sync/sync-store.ts',
      )?.rule,
    ).toBe('no-directory-stutter')
    expect(
      checkDirectoryStutter(
        '/repo/src/client/domain/prompt-suggestion/prompt-blockers.ts',
        'src/client/domain/prompt-suggestion/prompt-blockers.ts',
      )?.rule,
    ).toBe('no-directory-stutter')
    expect(
      checkDirectoryStutter(
        '/repo/src/host/board/messaging/rate-limiter.ts',
        'src/host/board/messaging/rate-limiter.ts',
      ),
    ).toBeNull()
    expect(
      checkDirectoryStutter(
        '/repo/src/client/state/board-sync/state-machine.ts',
        'src/client/state/board-sync/state-machine.ts',
      ),
    ).toBeNull()
  })

  it('passes naming and directory-stutter checks cleanly across the live repository', () => {
    const result = auditNaming(process.cwd())
    expect(result.filesChecked).toBeGreaterThan(0)
    expect(result.violations).toEqual([])
  })
})
