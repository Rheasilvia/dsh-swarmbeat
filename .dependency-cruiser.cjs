const PACKAGES_ROOT = 'src/packages'
const R = PACKAGES_ROOT
const PACKAGE_INTERNALS = `^${R}/[^/]+/[^/]+/`
const HOST_OUTER =
  '^src/host/(adapter|plugins)/|^src/host/(index|tools|commands|service|http-api|projection|config)\\.ts$'

module.exports = {
  forbidden: [
    {
      name: 'entrypoint-boundary-from-app',
      comment:
        'App and root code may import a package entry point (its root files), never its internal subfolders.',
      severity: 'error',
      from: { pathNot: `^${R}/` },
      to: { path: PACKAGE_INTERNALS },
    },
    {
      name: 'entrypoint-boundary-across-packages',
      comment:
        'Files inside a package may import each other freely, but may reach other packages only through their entry points.',
      severity: 'error',
      from: { path: `^${R}/([^/]+)/`, pathNot: `^${R}/[^/]+/tests/` },
      to: {
        path: PACKAGE_INTERNALS,
        pathNot: `^${R}/$1/`,
      },
    },
    {
      name: 'tests-through-entrypoints',
      comment:
        'Package tests may import any package entry points and their own tests/ fixtures, never any package internals.',
      severity: 'error',
      from: { path: `^${R}/([^/]+)/tests/` },
      to: {
        path: PACKAGE_INTERNALS,
        pathNot: `^${R}/$1/tests/`,
      },
    },
    {
      name: 'tests-folder-is-private',
      comment: 'A package tests/ folder is reachable only from tests.',
      severity: 'error',
      from: { pathNot: `^${R}/[^/]+/tests/` },
      to: { path: `^${R}/[^/]+/tests/` },
    },
    {
      name: 'no-circular',
      comment: 'No dependency cycles.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'shared-entrypoint-boundary',
      comment:
        'Files outside src/shared/ may import src/shared/index.ts or src/shared/prompts.ts, never internal modules.',
      severity: 'error',
      from: { pathNot: '^src/shared/' },
      to: {
        path: '^src/shared/',
        pathNot: '^src/shared/(index|prompts)\\.ts$',
      },
    },
    {
      name: 'shared-is-leaf',
      comment:
        'Shared domain is a pure leaf and cannot depend on other src/, playground/, or tests/ modules.',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/(?!shared/)|^playground/|^tests/' },
    },
    {
      name: 'shared-no-node',
      comment: 'Shared domain must remain isomorphic and never import Node built-ins.',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'shared-no-react',
      comment: 'Shared domain must remain framework-free and never import React.',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '(^|/)react(/|$)' },
    },
    {
      name: 'src-no-tests',
      comment: 'Production code in src/ must never import from tests/.',
      severity: 'error',
      from: { path: '^src/', pathNot: '^src/client/playground/' },
      to: { path: '^tests/' },
    },
    {
      name: 'host-board-entrypoint-boundary',
      comment:
        'Only src/host/board/index.ts is public; internal modules are private to src/host/board/.',
      severity: 'error',
      from: { pathNot: '^src/host/board/' },
      to: {
        path: '^src/host/board/',
        pathNot: '^src/host/board/index\\.ts$',
      },
    },
    {
      name: 'host-wake-entrypoint-boundary',
      comment:
        'Only src/host/wake/index.ts is public; internal modules are private to src/host/wake/.',
      severity: 'error',
      from: { pathNot: '^src/host/wake/' },
      to: {
        path: '^src/host/wake/',
        pathNot: '^src/host/wake/index\\.ts$',
      },
    },
    {
      name: 'host-workspace-entrypoint-boundary',
      comment:
        'Only src/host/workspace/index.ts is public; internal modules are private to src/host/workspace/.',
      severity: 'error',
      from: { pathNot: '^src/host/workspace/' },
      to: {
        path: '^src/host/workspace/',
        pathNot: '^src/host/workspace/index\\.ts$',
      },
    },
    {
      name: 'host-swarm-entrypoint-boundary',
      comment:
        'Only src/host/swarm/index.ts is public; internal modules are private to src/host/swarm/.',
      severity: 'error',
      from: { pathNot: '^src/host/swarm/' },
      to: {
        path: '^src/host/swarm/',
        pathNot: '^src/host/swarm/index\\.ts$',
      },
    },
    {
      name: 'host-adapter-entrypoint-boundary',
      comment:
        'Only src/host/adapter/index.ts is public; internal modules are private to src/host/adapter/.',
      severity: 'error',
      from: { pathNot: '^src/host/adapter/' },
      to: {
        path: '^src/host/adapter/',
        pathNot: '^src/host/adapter/index\\.ts$',
      },
    },
    {
      name: 'host-entrypoint-boundary',
      comment:
        'Only explicit src/host/ entrypoints are reachable from outside src/host/; internal files are private.',
      severity: 'error',
      from: { pathNot: '^src/host/' },
      to: {
        path: '^src/host/',
        pathNot:
          '^src/host/(index|tools|commands)\\.ts$|^src/host/(board|wake|workspace|swarm|adapter)/index\\.ts$',
      },
    },
    {
      name: 'host-engines-dag-board',
      comment:
        'Host board engine may depend only on shared, never wake, workspace, swarm, or outer host modules.',
      severity: 'error',
      from: { path: '^src/host/board/' },
      to: { path: `^src/host/(wake|workspace|swarm)/|${HOST_OUTER}` },
    },
    {
      name: 'host-engines-dag-workspace',
      comment:
        'Host workspace engine may depend only on shared, never board, wake, swarm, or outer host modules.',
      severity: 'error',
      from: { path: '^src/host/workspace/' },
      to: { path: `^src/host/(board|wake|swarm)/|${HOST_OUTER}` },
    },
    {
      name: 'host-engines-dag-wake',
      comment:
        'Host wake engine may depend on shared and board, never workspace, swarm, or outer host modules.',
      severity: 'error',
      from: { path: '^src/host/wake/' },
      to: { path: `^src/host/(workspace|swarm)/|${HOST_OUTER}` },
    },
    {
      name: 'host-engines-dag-swarm',
      comment: 'Host swarm engine may depend on engines and shared, never outer host adapters.',
      severity: 'error',
      from: { path: '^src/host/swarm/' },
      to: { path: HOST_OUTER },
    },
    {
      name: 'client-entrypoint-boundary',
      comment:
        'Files outside src/client/ (except tests/client/unit/) may import only explicit client entrypoints.',
      severity: 'error',
      from: { pathNot: '^src/client/|^tests/client/unit/' },
      to: {
        path: '^src/client/',
        pathNot: '^src/client/(index|sync|prefs|ui)\\.ts$|^src/client/preview\\.tsx$',
      },
    },
    {
      name: 'tests-client-unit-allowlist',
      comment:
        'Client unit tests may import explicit client entrypoints or domain/, state/, hooks/, and board/graph reducers.',
      severity: 'error',
      from: { path: '^tests/client/unit/' },
      to: {
        path: '^src/client/',
        pathNot:
          '^src/client/(index|sync|prefs|ui)\\.ts$|^src/client/preview\\.tsx$|^src/client/(domain|state|hooks)/|^src/client/features/(board|graph)/(BoardViewContext|useBoardController|.*-reducer)\\.tsx?$',
      },
    },
    {
      name: 'client-ui-no-dsh',
      comment: 'Internal UI seam must never re-export DSH slot mounts or playground modules.',
      severity: 'error',
      from: { path: '^src/client/ui\\.ts$' },
      to: { path: '^src/client/(dsh|playground|preview\\.tsx|index\\.ts)' },
    },
    {
      name: 'client-no-node-builtins',
      comment: 'Browser client domain must never import Node built-in modules.',
      severity: 'error',
      from: { path: '^src/client/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'client-no-node-packages',
      comment: 'Browser client package may depend only on shared, never Node runtime packages.',
      severity: 'error',
      from: { path: '^src/client/' },
      to: { path: '^src/host/' },
    },
    {
      name: 'node-packages-no-client',
      comment:
        'Node and domain packages must never depend on the browser client package or client UI.',
      severity: 'error',
      from: { path: '^src/host/' },
      to: {
        path: '^src/client/|(^|/)react(-dom)?(/|$)|@deepseek-ai/dsh-client-ui-',
      },
    },
    {
      name: 'client-domain-layer',
      comment: 'Client domain layer may only import shared or sibling domain files.',
      severity: 'error',
      from: { path: '^src/client/domain/' },
      to: {
        path: '^src/client/(state|hooks|components|features|dsh|playground|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts|preview\\.tsx)',
      },
    },
    {
      name: 'client-domain-no-react',
      comment: 'Client domain layer must remain framework-free and never import React.',
      severity: 'error',
      from: { path: '^src/client/domain/' },
      to: { path: '(^|/)react(/|$)' },
    },
    {
      name: 'client-state-layer',
      comment: 'Client state layer may depend on domain, not hooks, components, features, or dsh.',
      severity: 'error',
      from: { path: '^src/client/state/' },
      to: {
        path: '^src/client/(hooks|components|features|dsh|playground|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts|preview\\.tsx)',
      },
    },
    {
      name: 'client-state-no-react',
      comment: 'Client state layer must remain framework-free and never import React.',
      severity: 'error',
      from: { path: '^src/client/state/' },
      to: { path: '(^|/)react(/|$)' },
    },
    {
      name: 'client-hooks-layer',
      comment:
        'Client hooks layer may depend on domain and state, not components, features, or dsh.',
      severity: 'error',
      from: { path: '^src/client/hooks/' },
      to: {
        path: '^src/client/(components|features|dsh|playground|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts|preview\\.tsx)',
      },
    },
    {
      name: 'client-components-layer',
      comment: 'Client components layer may depend on domain/state/hooks, not features or dsh.',
      severity: 'error',
      from: { path: '^src/client/components/' },
      to: {
        path: '^src/client/(features|dsh|playground|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts|preview\\.tsx)',
      },
    },
    {
      name: 'client-features-layer',
      comment: 'Client features layer may not depend on dsh host adapters or playground.',
      severity: 'error',
      from: { path: '^src/client/features/' },
      to: {
        path: '^src/client/(dsh|playground|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts|preview\\.tsx)',
      },
    },
    {
      name: 'client-prod-no-playground',
      comment: 'Production client modules must never depend on playground or test fixtures.',
      severity: 'error',
      from: { path: '^src/client/', pathNot: '^src/client/(playground/|preview\\.tsx$)' },
      to: { path: '^src/client/(playground/|preview\\.tsx$)|^tests/fixtures/' },
    },
    {
      name: 'client-playground-no-dsh',
      comment:
        'Playground modules must never depend on DSH slot mount adapters, client index, or host.',
      severity: 'error',
      from: { path: '^src/client/playground/|^playground/' },
      to: {
        path: `^src/client/(index\\.ts$|dsh/)|^${R}/(board|wake|workspace|swarm|host)/|^src/host/`,
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      conditionNames: ['source', 'types', 'import', 'default'],
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
    },
  },
}
