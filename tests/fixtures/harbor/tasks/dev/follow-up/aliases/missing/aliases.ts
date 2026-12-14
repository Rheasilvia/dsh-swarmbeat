export function splitAliases(text: string) {
  return text
    .split(/(?<!\\)[,|]/u)
    .map((part) => part.replace(/\\([,|\\])/gu, '$1').trim())
    .filter(Boolean)
}
