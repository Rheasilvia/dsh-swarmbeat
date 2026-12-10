const PACKAGES_ROOT = 'src/packages'
const R = PACKAGES_ROOT
const PACKAGE_INTERNALS = `^${R}/[^/]+/[^/]+/`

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
      name: 'protocol-is-leaf',
      comment: 'Protocol package is a pure leaf and cannot depend on other packages.',
      severity: 'error',
      from: { path: `^${R}/protocol/` },
      to: { path: `^${R}/(?!protocol/)` },
    },
    {
      name: 'client-no-node-packages',
      comment: 'Browser client package may depend only on protocol, never Node runtime packages.',
      severity: 'error',
      from: { path: `^${R}/client/` },
      to: { path: `^${R}/(board|wake|workspace|swarm|host)/` },
    },
    {
      name: 'node-packages-no-client',
      comment: 'Node and domain packages must never depend on the browser client package.',
      severity: 'error',
      from: { path: `^${R}/(protocol|board|wake|workspace|swarm|host)/` },
      to: { path: `^${R}/client/` },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
    },
  },
}
