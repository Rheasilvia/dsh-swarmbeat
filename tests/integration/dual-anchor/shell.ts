function quotePowerShell(text: string): string {
  return "'" + text.replaceAll("'", "''") + "'"
}

function quoteBash(text: string): string {
  return "'" + text.replaceAll("'", "'\\''") + "'"
}

export function shellFor(platform: NodeJS.Platform) {
  if (platform === 'win32') {
    return {
      name: 'pwsh',
      executor: 'SandboxPwshExecutor',
      write(target: string, content: string) {
        return `Set-Content -LiteralPath ${quotePowerShell(target)} -Value ${quotePowerShell(content)} -Encoding utf8 -NoNewline -ErrorAction Stop`
      },
    } as const
  }
  return {
    name: 'bash',
    executor: 'SandboxBashExecutor',
    write(target: string, content: string) {
      return `printf %s ${quoteBash(content)} > ${quoteBash(target)}`
    },
  } as const
}

export const sandboxShell = shellFor(process.platform)
