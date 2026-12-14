export function splitAliases(text: string) {
  return text
    .split(/[,|]/u)
    .map((x) => x.trim())
    .filter(Boolean)
}
