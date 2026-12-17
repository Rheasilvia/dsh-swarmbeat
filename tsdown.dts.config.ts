import { type UserConfig } from 'tsdown'
import {
  createMarkdownTextPlugin,
  createSvgRawPlugin,
  emitSourcemap,
  isClientExternal,
  isHostExternal,
  PLATFORM_MODULES,
} from './tsdown.config.ts'

const dtsConfig: UserConfig = {
  name: 'dsh-swarmbeat-dts',
  entry: {
    index: 'src/index.ts',
    tools: 'src/tools.ts',
    commands: 'src/commands.ts',
    'client/index': 'src/client/index.ts',
  },
  outDir: 'lib/types',
  format: 'esm',
  clean: true,
  fixedExtension: false,
  dts: {
    emitDtsOnly: true,
    sourcemap: emitSourcemap,
    tsconfig: 'tsconfig.build.json',
  },
  plugins: [createMarkdownTextPlugin(), createSvgRawPlugin()],
  deps: {
    neverBundle: (specifier: string) =>
      isHostExternal(specifier) ||
      isClientExternal(specifier) ||
      PLATFORM_MODULES.some((pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`)),
  },
}

export default dtsConfig
