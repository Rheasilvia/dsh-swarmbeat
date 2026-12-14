export const splitAliases = (text: string) =>
  text
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
