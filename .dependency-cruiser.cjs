const HOST_OUTER =
  '^src/host/(adapter|providers|plugins|http|service)/|^src/host/(index|tools|commands|projection|config|compat)\\.ts$'

module.exports = {
  forbidden: [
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
        'Files outside src/shared/ may import only src/shared/index.ts, never internal modules.',
      severity: 'error',
      from: { pathNot: '^src/shared/' },
      to: {
        path: '^src/shared/',
        pathNot: '^src/shared/index\\.ts$',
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
      name: 'host-agent-entrypoint-boundary',
      comment:
        'Only src/host/agent/index.ts is public; internal prompts, skills, and tools modules are private to src/host/agent/.',
      severity: 'error',
      from: { pathNot: '^src/host/agent/' },
      to: {
        path: '^src/host/agent/',
        pathNot: '^src/host/agent/index\\.ts$',
      },
    },
    {
      name: 'host-http-entrypoint-boundary',
      comment: 'Only src/host/http/index.ts is public; internal HTTP/SSE modules are private.',
      severity: 'error',
      from: { pathNot: '^src/host/http/' },
      to: {
        path: '^src/host/http/',
        pathNot: '^src/host/http/index\\.ts$',
      },
    },
    {
      name: 'host-service-entrypoint-boundary',
      comment: 'Only src/host/service/index.ts is public; internal service modules are private.',
      severity: 'error',
      from: { pathNot: '^src/host/service/' },
      to: {
        path: '^src/host/service/',
        pathNot: '^src/host/service/index\\.ts$',
      },
    },
    {
      name: 'host-platform-entrypoint-boundary',
      comment:
        'Only src/host/platform/index.ts is public; internal modules are private to src/host/platform/.',
      severity: 'error',
      from: { pathNot: '^src/host/platform/' },
      to: {
        path: '^src/host/platform/',
        pathNot: '^src/host/platform/index\\.ts$',
      },
    },
    {
      name: 'host-persistence-entrypoint-boundary',
      comment:
        'Only src/host/persistence/index.ts is public; internal storage, log, and SQLite modules are private to src/host/persistence/.',
      severity: 'error',
      from: { pathNot: '^src/host/persistence/' },
      to: {
        path: '^src/host/persistence/',
        pathNot: '^src/host/persistence/index\\.ts$',
      },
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
      name: 'host-providers-entrypoint-boundary',
      comment:
        'Only src/host/index.ts may lazily load src/host/providers/dsh-*.ts; external callers may import only src/host/providers/index.ts.',
      severity: 'error',
      from: { pathNot: '^src/host/providers/|^src/host/index\\.ts$' },
      to: {
        path: '^src/host/providers/',
        pathNot: '^src/host/providers/index\\.ts$',
      },
    },
    {
      name: 'host-providers-index-only-lazy-entries',
      comment:
        'src/host/index.ts may only lazily import top-level provider entries dsh-03.ts or dsh-04.ts.',
      severity: 'error',
      from: { path: '^src/host/index\\.ts$' },
      to: {
        path: '^src/host/providers/',
        pathNot: '^src/host/providers/dsh-(03|04)\\.ts$',
      },
    },
    {
      name: 'host-providers-no-cross-line-03-to-04',
      comment: 'DSH 0.3 provider must never import DSH 0.4 provider modules.',
      severity: 'error',
      from: { path: '^src/host/providers/(dsh-03\\.ts|v03/)' },
      to: { path: '^src/host/providers/(dsh-04\\.ts|v04/)' },
    },
    {
      name: 'host-providers-no-cross-line-04-to-03',
      comment: 'DSH 0.4 provider must never import DSH 0.3 provider modules.',
      severity: 'error',
      from: { path: '^src/host/providers/(dsh-04\\.ts|v04/)' },
      to: { path: '^src/host/providers/(dsh-03\\.ts|v03/)' },
    },
    {
      name: 'host-providers-shared-no-line-specific',
      comment:
        'Shared provider helpers must remain line-agnostic and never import v03 or v04 modules.',
      severity: 'error',
      from: { path: '^src/host/providers/shared/' },
      to: { path: '^src/host/providers/(dsh-03\\.ts|dsh-04\\.ts|v03/|v04/)' },
    },
    {
      name: 'host-common-layers-no-providers',
      comment:
        'Shared host layers must depend on the DshRuntimeProvider port, never concrete provider implementations.',
      severity: 'error',
      from: { path: '^src/host/(adapter|service|http|plugins)/' },
      to: { path: '^src/host/providers/' },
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
          '^src/host/(index|tools|commands)\\.ts$|^src/host/(agent|platform|persistence|board|wake|workspace|swarm|adapter|providers|http|service)/index\\.ts$',
      },
    },
    {
      name: 'host-engines-dag-agent',
      comment:
        'Host agent domain (prompts, skills, tools) is a pure leaf and may depend only on shared, never Node built-ins or other host engines.',
      severity: 'error',
      from: { path: '^src/host/agent/' },
      to: {
        pathNot: '^src/host/agent/|^src/shared/',
      },
    },
    {
      name: 'host-engines-dag-platform',
      comment:
        'Host platform engine is a leaf engine and may depend only on shared and Node built-ins.',
      severity: 'error',
      from: { path: '^src/host/platform/' },
      to: {
        pathNot: '^src/host/platform/|^src/shared/',
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'host-engines-dag-persistence',
      comment:
        'Host persistence layer may depend only on shared, platform, compat, Node built-ins, and external runtime types, never domain engines or outer host layers.',
      severity: 'error',
      from: { path: '^src/host/persistence/' },
      to: {
        path: '^src/host/(agent|board|workspace|wake|swarm|adapter|providers|plugins|http|service)/|^src/host/(index|tools|commands|projection|config)\\.ts$',
      },
    },
    {
      name: 'host-persistence-internal-dag-core',
      comment:
        'Persistence shared core primitives must not depend on board or sqlite storage domains.',
      severity: 'error',
      from: { path: '^src/host/persistence/core/' },
      to: { path: '^src/host/persistence/(board|sqlite)/' },
    },
    {
      name: 'host-persistence-internal-dag-board-no-sqlite',
      comment: 'Board file persistence must remain isolated from DSH_HOME SQLite persistence.',
      severity: 'error',
      from: { path: '^src/host/persistence/board/' },
      to: { path: '^src/host/persistence/sqlite/' },
    },
    {
      name: 'host-persistence-internal-dag-sqlite-no-board',
      comment:
        'DSH_HOME SQLite persistence must remain isolated from Swarm board file persistence.',
      severity: 'error',
      from: { path: '^src/host/persistence/sqlite/' },
      to: { path: '^src/host/persistence/board/' },
    },
    {
      name: 'host-engines-dag-board',
      comment:
        'Host board engine may depend only on shared, platform, and persistence, never wake, workspace, swarm, or outer host modules.',
      severity: 'error',
      from: { path: '^src/host/board/' },
      to: { path: `^src/host/(wake|workspace|swarm)/|${HOST_OUTER}` },
    },
    {
      name: 'host-service-no-io-or-http-direct',
      comment:
        'Host application service layer must not import node:fs, node:sqlite, or src/host/http/; inbound adapters depend inward on service ports and all storage I/O routes through @host/persistence.',
      severity: 'error',
      from: { path: '^src/host/service/' },
      to: { path: '^node:(fs|fs/promises|sqlite)$|^src/host/http/' },
    },
    {
      name: 'host-service-executor-pure-ports',
      comment:
        'Session executor use-case orchestration must depend only on injected outbound ports in service/ports.ts, never concrete @host/persistence implementations.',
      severity: 'error',
      from: { path: '^src/host/service/executor\\.ts$' },
      to: { path: '^src/host/persistence/' },
    },
    {
      name: 'host-service-turns-pure-ports',
      comment:
        'Turn index use-case orchestration must depend only on injected outbound ports in service/ports.ts, never concrete @host/persistence implementations.',
      severity: 'error',
      from: { path: '^src/host/service/turns\\.ts$' },
      to: { path: '^src/host/persistence/' },
    },
    {
      name: 'host-http-no-persistence-direct',
      comment:
        'Host HTTP transport layer must not import persistence or node:sqlite directly; go through SwarmLookupProvider and Board facades.',
      severity: 'error',
      from: { path: '^src/host/http/' },
      to: { path: '^src/host/persistence/|^node:sqlite$' },
    },
    {
      name: 'host-engines-dag-workspace',
      comment:
        'Host workspace engine may depend only on shared and platform, never board, wake, swarm, or outer host modules.',
      severity: 'error',
      from: { path: '^src/host/workspace/' },
      to: { path: `^src/host/(board|wake|swarm)/|${HOST_OUTER}` },
    },
    {
      name: 'host-engines-dag-wake',
      comment:
        'Host wake engine may depend on shared, platform, and board, never workspace, swarm, or outer host modules.',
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
      comment: 'Files outside src/client/ may import only explicit client entrypoints.',
      severity: 'error',
      from: { pathNot: '^src/client/' },
      to: {
        path: '^src/client/',
        pathNot: '^src/client/(index|sync|prefs|ui)\\.ts$',
      },
    },
    {
      name: 'client-state-board-sync-entrypoint-boundary',
      comment:
        'Only src/client/state/board-sync/index.ts is public; internal board-sync modules are private.',
      severity: 'error',
      from: { pathNot: '^src/client/state/board-sync/' },
      to: {
        path: '^src/client/state/board-sync/',
        pathNot: '^src/client/state/board-sync/index\\.ts$',
      },
    },
    {
      name: 'client-state-preferences-entrypoint-boundary',
      comment:
        'Only src/client/state/preferences/index.ts is public; internal preferences modules are private.',
      severity: 'error',
      from: { pathNot: '^src/client/state/preferences/' },
      to: {
        path: '^src/client/state/preferences/',
        pathNot: '^src/client/state/preferences/index\\.ts$',
      },
    },
    {
      name: 'client-ui-no-dsh',
      comment:
        'Internal UI seam must never re-export DSH slot mounts, client index, or playground modules.',
      severity: 'error',
      from: { path: '^src/client/ui\\.ts$' },
      to: { path: '^src/client/(dsh|index\\.ts)|^playground/' },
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
      from: { path: '^src/host/|^src/(index|tools|commands)\\.ts$|^tests/host/' },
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
        path: '^src/client/(state|hooks|components|features|dsh|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts)',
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
        path: '^src/client/(hooks|components|features|dsh|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts)',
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
        path: '^src/client/(components|features|dsh|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts)',
      },
    },
    {
      name: 'client-components-layer',
      comment: 'Client components layer may depend on domain/state/hooks, not features or dsh.',
      severity: 'error',
      from: { path: '^src/client/components/' },
      to: {
        path: '^src/client/(features|dsh|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts)',
      },
    },
    {
      name: 'client-features-layer',
      comment: 'Client features layer may not depend on dsh host adapters.',
      severity: 'error',
      from: { path: '^src/client/features/' },
      to: {
        path: '^src/client/(dsh|index\\.ts|sync\\.ts|prefs\\.ts|ui\\.ts)',
      },
    },
    {
      name: 'client-feature-stage-isolated',
      comment: 'Client stage feature is a leaf feature and may not import sibling features.',
      severity: 'error',
      from: { path: '^src/client/features/stage/' },
      to: { path: '^src/client/features/(?!stage/)' },
    },
    {
      name: 'client-feature-graph-isolated',
      comment: 'Client graph feature is a leaf feature and may not import sibling features.',
      severity: 'error',
      from: { path: '^src/client/features/graph/' },
      to: { path: '^src/client/features/(?!graph/)' },
    },
    {
      name: 'client-feature-chat-isolated',
      comment: 'Client chat feature is a leaf feature and may not import sibling features.',
      severity: 'error',
      from: { path: '^src/client/features/chat/' },
      to: { path: '^src/client/features/(?!chat/)' },
    },
    {
      name: 'client-feature-session-isolated',
      comment: 'Client session feature is a leaf feature and may not import sibling features.',
      severity: 'error',
      from: { path: '^src/client/features/session/' },
      to: { path: '^src/client/features/(?!session/)' },
    },
    {
      name: 'client-feature-overview-dag',
      comment:
        'Client overview feature may depend only on stage (thumb and curation), never board, graph, chat, or session.',
      severity: 'error',
      from: { path: '^src/client/features/overview/' },
      to: { path: '^src/client/features/(?!overview/|stage/)' },
    },
    {
      name: 'client-feature-board-dag',
      comment:
        'Client board workspace shell may compose overview, stage, and graph, never chat or session.',
      severity: 'error',
      from: { path: '^src/client/features/board/' },
      to: { path: '^src/client/features/(chat|session)/' },
    },
    {
      name: 'client-dsh-layer',
      comment: 'Client dsh layer must not import public client entrypoints or playground.',
      severity: 'error',
      from: { path: '^src/client/dsh/' },
      to: { path: '^src/client/(index|sync|prefs|ui)\\.ts$|^playground/' },
    },
    {
      name: 'src-no-playground',
      comment: 'Production modules in src/ must never depend on playground/.',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^playground/' },
    },
    {
      name: 'tests-client-no-playground',
      comment: 'Client tests must never depend on playground/.',
      severity: 'error',
      from: { path: '^tests/client/' },
      to: { path: '^playground/' },
    },
    {
      name: 'playground-isolation',
      comment:
        'Playground may only import @client/{sync,prefs,ui}, @shared, and tests/fixtures/ — never src/client/index.ts, internal client layers, or src/host/.',
      severity: 'error',
      from: { path: '^playground/' },
      to: {
        path: '^src/(?!shared/index\\.ts$|client/(sync|prefs|ui)\\.ts$)|^tests/(?!fixtures/)',
      },
    },
  ],
  options: {
    exclude: { path: '(^|/)\\.venv/' },
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      conditionNames: ['source', 'types', 'import', 'default'],
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
    },
  },
}
