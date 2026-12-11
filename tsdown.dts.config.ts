import { type UserConfig } from 'tsdown'
import { isClientExternal, isHostExternal, PLATFORM_MODULES } from './tsdown.config.ts'

const dtsConfig: UserConfig = {
  name: 'dsh-agy-swarm-dts',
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
    sourcemap: true,
    tsconfig: 'tsconfig.build.json',
  },
  deps: {
    neverBundle: (specifier: string) =>
      isHostExternal(specifier) ||
      isClientExternal(specifier) ||
      PLATFORM_MODULES.some((pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`)),
  },
}

export default dtsConfig
