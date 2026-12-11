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
      from: { path: '^src/' },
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
      name: 'client-no-node-packages',
      comment: 'Browser client package may depend only on shared, never Node runtime packages.',
      severity: 'error',
      from: { path: `^${R}/client/|^src/client/` },
      to: { path: `^${R}/host/|^src/host/` },
    },
    {
      name: 'node-packages-no-client',
      comment:
        'Node and domain packages must never depend on the browser client package or client UI.',
      severity: 'error',
      from: { path: `^${R}/host/|^src/host/` },
      to: {
        path: `^${R}/client/|^src/client/|(^|/)react(-dom)?(/|$)|@deepseek-ai/dsh-client-ui-`,
      },
    },
    {
      name: 'client-domain-layer',
      comment: 'Client domain layer may only import protocol or sibling domain files.',
      severity: 'error',
      from: { path: `^${R}/client/lib/domain/` },
      to: { path: `^${R}/client/lib/(state|primitives|views|dsh|playground)/` },
    },
    {
      name: 'client-domain-no-react',
      comment: 'Client domain layer must remain framework-free and never import React.',
      severity: 'error',
      from: { path: `^${R}/client/lib/domain/` },
      to: { path: '(^|/)react(/|$)' },
    },
    {
      name: 'client-state-layer',
      comment:
        'Client state layer may depend on domain, not primitives, views, dsh, or playground.',
      severity: 'error',
      from: { path: `^${R}/client/lib/state/` },
      to: { path: `^${R}/client/lib/(primitives|views|dsh|playground)/` },
    },
    {
      name: 'client-primitives-layer',
      comment: 'Client primitives layer may depend on domain/state, not views, dsh, or playground.',
      severity: 'error',
      from: { path: `^${R}/client/lib/primitives/` },
      to: { path: `^${R}/client/lib/(views|dsh|playground)/` },
    },
    {
      name: 'client-views-layer',
      comment: 'Client views layer may not depend on dsh host adapters or playground.',
      severity: 'error',
      from: { path: `^${R}/client/lib/views/` },
      to: { path: `^${R}/client/lib/(dsh|playground)/` },
    },
    {
      name: 'client-dsh-no-playground',
      comment: 'Production DSH mount adapters must never depend on playground fixtures or UI.',
      severity: 'error',
      from: { path: `^${R}/client/lib/dsh/` },
      to: { path: `^${R}/client/lib/playground/` },
    },
    {
      name: 'client-entry-no-playground',
      comment: 'Production client index entrypoint must never depend on playground modules.',
      severity: 'error',
      from: { path: `^${R}/client/index\\.ts$` },
      to: { path: `^${R}/client/lib/playground/` },
    },
    {
      name: 'client-playground-no-dsh',
      comment: 'Playground modules must never depend on DSH slot mount adapters or client index.',
      severity: 'error',
      from: { path: `^${R}/client/lib/playground/` },
      to: { path: `^${R}/client/(index\\.ts$|lib/dsh/)` },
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
