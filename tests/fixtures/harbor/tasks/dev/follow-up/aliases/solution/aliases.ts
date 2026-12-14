export function splitAliases(text: string) {
  const result = []
  let part = ''
  let escaped = false
  for (const c of text) {
    if (escaped) {
      part += ',|\\'.includes(c) ? c : '\\' + c
      escaped = false
    } else if (c === '\\') escaped = true
    else if (c === ',' || c === '|') {
      if (part.trim()) result.push(part.trim())
      part = ''
    } else part += c
  }
  if (escaped) part += '\\'
  if (part.trim()) result.push(part.trim())
  return result
}
