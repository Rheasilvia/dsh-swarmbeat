import { transform, type CSSModuleExports } from 'lightningcss'
import { existsSync, globSync, readdirSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { Rolldown, type TsdownPlugin, type UserConfig } from 'tsdown'

const CSS_VIRTUAL_PREFIX = '\0dsh-css:'
const CSS_VIRTUAL_SUFFIX = '.mjs'
const CSS_NAMES_SUFFIX = CSS_VIRTUAL_SUFFIX + '?names'
const SVG_RAW_VIRTUAL_PREFIX = '\0dsh-svg-raw:'
const SVG_RAW_VIRTUAL_SUFFIX = '.mjs'
const STYLE_MARKER = '"__DSH_SWARMBEAT_META__"'
const TOKENS_CSS_PATH = 'src/client/components/tokens.module.css'
const PRIMITIVES_CSS_PATH = 'src/client/components/primitives.module.css'

const nodeEnv = process.env['NODE_ENV'] ?? 'production'
const isWatch = process.argv.includes('--watch') || process.argv.includes('-w')
const isDev = nodeEnv === 'development' || isWatch
export const emitSourcemap = isDev || process.env['SWARMBEAT_SOURCEMAP'] === '1'

export const PLATFORM_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
] as const

const PLATFORM_REQUESTS = new Set<string>(PLATFORM_MODULES)

export const HOST_EXTERNALS = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-client-connection',
  '@deepseek-ai/dsh-commands',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session-projection',
  '@deepseek-ai/dsh-session-store',
  '@deepseek-ai/dsh-subagent',
  '@deepseek-ai/dsh-system-prompt',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-working-directory',
  '@deepseek-ai/schemastery',
  'umzug',
  'zod',
] as const

export function isClientExternal(specifier: string): boolean {
  const normalized = specifier.endsWith('/client')
    ? specifier.slice(0, -'/client'.length)
    : specifier
  return PLATFORM_REQUESTS.has(normalized)
}

export function isHostExternal(specifier: string): boolean {
  return (
    isBuiltin(specifier) ||
    HOST_EXTERNALS.some((pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`))
  )
}

function createClientCssPlugin(packageId: string, packageDir: string): TsdownPlugin {
  const styles = new Map<string, { path: string; code: string }>()

  return {
    name: 'dsh-swarmbeat-client-css',
    async resolveId(source: string, importer: string | undefined) {
      if (source.startsWith(CSS_VIRTUAL_PREFIX)) return source
      if (!source.endsWith('.module.css')) return null
      if (source.startsWith('@')) {
        const resolved = await this.resolve(source, importer, { skipSelf: true })
        if (resolved === null) return null
        return `${CSS_VIRTUAL_PREFIX}${resolved.id}${CSS_VIRTUAL_SUFFIX}`
      }
      const base = importer === undefined ? packageDir : dirname(importer)
      return `${CSS_VIRTUAL_PREFIX}${resolve(base, source)}${CSS_VIRTUAL_SUFFIX}`
    },
    async load(virtualId: string) {
      if (!virtualId.startsWith(CSS_VIRTUAL_PREFIX)) return null
      if (!virtualId.endsWith(CSS_NAMES_SUFFIX)) {
        return {
          code: `export * as default from ${JSON.stringify(virtualId + '?names')}`,
          moduleSideEffects: 'no-treeshake',
        }
      }
      const fileId = virtualId.slice(CSS_VIRTUAL_PREFIX.length, -CSS_NAMES_SUFFIX.length)
      this.addWatchFile(fileId)
      const source = await readFile(fileId)
      const relPath = relative(packageDir, fileId).split(sep).join('/')
      const compiled = transform({
        filename: relPath,
        code: source,
        cssModules: { pattern: '[hash]_[local]' },
        minify: true,
      })
      const exportsMap: CSSModuleExports = compiled.exports ?? {}
      const entries = Object.entries(exportsMap).sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0,
      )
      for (const [local, exported] of entries) {
        if (exported.composes.length > 0) {
          throw new Error(
            `tsdown: ${packageId}: ${relPath} uses unsupported CSS composes on ".${local}". Import '@client/components/primitives.module.css' before local '*.module.css' and compose with cx() from '@client/components/cx'.`,
          )
        }
      }
      const classes = entries.map(
        ([local, exported], i) =>
          `const c${String(i)}=${JSON.stringify(exported.name)}; export { c${String(i)} as ${JSON.stringify(local)} };`,
      )
      styles.set(virtualId, {
        path: relPath,
        code: compiled.code.toString(),
      })
      return {
        code: classes.join('\n'),
        moduleSideEffects: true,
      }
    },
    renderChunk(code: string, chunk: Rolldown.RenderedChunk) {
      const markerIndex = code.indexOf(STYLE_MARKER)
      if (markerIndex < 0 || code.indexOf(STYLE_MARKER, markerIndex + STYLE_MARKER.length) !== -1) {
        throw new Error(
          `tsdown: ${packageId}: missing or duplicate style marker in ${chunk.fileName}`,
        )
      }
      const matched = new Map<string, string>()
      for (const moduleId of Object.keys(chunk.modules)) {
        const entry = styles.get(moduleId)
        if (entry !== undefined) {
          matched.set(entry.path, entry.code)
        }
      }
      const priorityOf = (pathKey: string): number => {
        if (pathKey === TOKENS_CSS_PATH) return 0
        if (pathKey === PRIMITIVES_CSS_PATH) return 1
        return 2
      }
      const sortedEntries = [...matched.entries()].sort(([left], [right]) => {
        const priorityDiff = priorityOf(left) - priorityOf(right)
        if (priorityDiff !== 0) return priorityDiff
        return left < right ? -1 : left > right ? 1 : 0
      })
      const stylesheetEntries = sortedEntries.map(
        ([pathKey, cssText]) => `${JSON.stringify(pathKey)}:{text:()=>${JSON.stringify(cssText)}}`,
      )
      const replacement = `{${stylesheetEntries.join(',')}}`
      const output = new Rolldown.RolldownMagicString(code)
      output.overwrite(markerIndex, markerIndex + STYLE_MARKER.length, replacement)
      return output
    },
  }
}

function createHostPromptsPlugin(): TsdownPlugin {
  const paths = ['src/host/agent/**/*.md', 'src/host/agent/**/*.json']
    .flatMap((pattern) => globSync(pattern, { cwd: packageDir }))
    .map((file) => file.replaceAll('\\', '/'))
    .sort()
    .map((file) => resolve(packageDir, file))
  const registry = '\0swarmbeat-prompts'
  return {
    name: 'dsh-swarmbeat-host-prompts',
    resolveId(id: string) {
      return id === registry ? id : null
    },
    async load(id: string) {
      if (id === registry) {
        const fragments = await Promise.all(
          paths.map(async (file) => {
            this.addWatchFile(file)
            const text = await readFile(file, 'utf8')
            return file.endsWith('.json') ? (JSON.parse(text) as unknown) : text
          }),
        )
        this.emitFile({
          type: 'asset',
          fileName: 'prompts.br',
          source: brotliCompressSync(JSON.stringify(fragments)),
        })
        return {
          moduleType: 'js',
          code: `import {readFileSync} from 'node:fs'
import {brotliDecompressSync} from 'node:zlib'
export default JSON.parse(brotliDecompressSync(readFileSync(new URL('./prompts.br',import.meta.url))).toString('utf8'))`,
        }
      }
      const cleanId = id.split('?')[0] ?? id
      if (!cleanId.endsWith('.md') && !cleanId.endsWith('.json')) return null
      const index = paths.indexOf(resolve(cleanId))
      if (index < 0) {
        if (cleanId.endsWith('.md')) throw new Error('Unexpected host prompt ' + cleanId)
        return null
      }
      return {
        moduleType: 'js',
        code: `import fragments from ${JSON.stringify(registry)}
export default fragments[${String(index)}]`,
      }
    },
  }
}

export function createMarkdownTextPlugin(): TsdownPlugin {
  return {
    name: 'dsh-swarmbeat-markdown-text',
    async load(id: string) {
      const cleanId = id.split('?')[0] ?? id
      if (!cleanId.endsWith('.md')) return null
      this.addWatchFile(cleanId)
      const content = await readFile(cleanId, 'utf8')
      return {
        code: `export default ${JSON.stringify(content)};`,
        moduleType: 'js',
      }
    },
  }
}

export function createSvgRawPlugin(): TsdownPlugin {
  return {
    name: 'dsh-swarmbeat-svg-raw',
    async resolveId(source: string, importer: string | undefined) {
      const queryIndex = source.indexOf('?')
      if (queryIndex < 0) return null
      const cleanSource = source.slice(0, queryIndex)
      const query = source.slice(queryIndex + 1)
      if (query !== 'raw' || !cleanSource.endsWith('.svg')) return null
      if (source.startsWith('@')) {
        const resolved = await this.resolve(cleanSource, importer, { skipSelf: true })
        if (resolved === null) return null
        return `${SVG_RAW_VIRTUAL_PREFIX}${resolved.id}${SVG_RAW_VIRTUAL_SUFFIX}`
      }
      const base = importer === undefined ? packageDir : dirname(importer)
      return `${SVG_RAW_VIRTUAL_PREFIX}${resolve(base, cleanSource)}${SVG_RAW_VIRTUAL_SUFFIX}`
    },
    async load(virtualId: string) {
      if (!virtualId.startsWith(SVG_RAW_VIRTUAL_PREFIX)) return null
      const fileId = virtualId.slice(SVG_RAW_VIRTUAL_PREFIX.length, -SVG_RAW_VIRTUAL_SUFFIX.length)
      this.addWatchFile(fileId)
      const content = await readFile(fileId, 'utf8')
      return {
        code: `export default ${JSON.stringify(content)};`,
        moduleType: 'js',
      }
    },
  }
}

function createCleanStaleMapsPlugin(outDir: string): TsdownPlugin {
  return {
    name: 'dsh-swarmbeat-clean-stale-maps',
    buildStart() {
      if (emitSourcemap || !existsSync(outDir)) return
      for (const name of readdirSync(outDir)) {
        if (name.endsWith('.js.map')) {
          rmSync(join(outDir, name), { force: true })
        }
      }
    },
  }
}

const packageDir = import.meta.dirname

function createHostEntryConfig(entryName: string, entryPath: string): UserConfig {
  return {
    name: `dsh-swarmbeat/${entryName}`,
    entry: {
      [entryName]: entryPath,
    },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    dts: false,
    sourcemap: emitSourcemap,
    minify: !isDev,
    outputOptions: {
      ...(entryName === 'index'
        ? {
            chunkFileNames: 'providers/[name].js',
            codeSplitting: {
              groups: [{ name: 'shared', test: /src[\\/]host[\\/]adapter[\\/]shared[\\/]/ }],
            },
          }
        : {}),
      ...(!isDev ? { comments: false } : {}),
    },
    clean: false,
    fixedExtension: false,
    plugins: [
      entryName === 'index' && !isDev ? createHostPromptsPlugin() : createMarkdownTextPlugin(),
    ],
    deps: {
      neverBundle: isHostExternal,
    },
  }
}

const clientConfig: UserConfig = {
  name: 'dsh-swarmbeat/client',
  entry: {
    client: 'src/client/index.ts',
  },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  dts: false,
  sourcemap: emitSourcemap,
  minify: isDev ? { compress: false, mangle: false } : true,
  clean: false,
  fixedExtension: false,
  deps: {
    neverBundle: isClientExternal,
    alwaysBundle: (specifier: string) => !isClientExternal(specifier),
  },
  inputOptions: {
    transform: {
      jsx: { runtime: 'automatic', importSource: '@client/components' },
    },
    resolve: {
      conditionNames: [
        nodeEnv === 'development' ? 'development' : 'production',
        'browser',
        'import',
        'module',
        'default',
      ],
    },
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(nodeEnv),
    'import.meta.env.MODE': JSON.stringify(nodeEnv),
    'import.meta.env': JSON.stringify({ MODE: nodeEnv }),
  },
  plugins: [
    createCleanStaleMapsPlugin(resolve(packageDir, 'lib')),
    createMarkdownTextPlugin(),
    createSvgRawPlugin(),
    createClientCssPlugin('dsh-swarmbeat', packageDir),
  ],
  outputOptions: {
    entryFileNames: 'client.js',
    sourcemapExcludeSources: false,
    ...(!isDev ? { comments: false } : {}),
    banner: `(()=>{window.__ModuleLoader__.load({id:"dsh-swarmbeat",meta:()=>({stylesheets:${STYLE_MARKER}}),factory:(require)=>{`,
    intro: 'var module={exports:{}};var exports=module.exports;',
    footer: 'return module.exports;}});})();',
  },
}

export default [
  createHostEntryConfig('index', 'src/index.ts'),
  createHostEntryConfig('tools', 'src/tools.ts'),
  createHostEntryConfig('commands', 'src/commands.ts'),
  clientConfig,
]
