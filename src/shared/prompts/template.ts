const PLACEHOLDER_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g

export function renderPromptTemplate(
  template: string,
  variables: Readonly<Record<string, string | undefined>>,
): string {
  return template.replace(PLACEHOLDER_PATTERN, (_fullMatch, rawKey: string) => {
    const key = rawKey.trim()
    if (!Object.hasOwn(variables, key)) {
      throw new Error(`Unresolved prompt template placeholder: "{{${key}}}"`)
    }
    const value = variables[key]
    if (value === undefined) {
      throw new Error(`Unresolved prompt template placeholder: "{{${key}}}"`)
    }
    return value
  })
}
