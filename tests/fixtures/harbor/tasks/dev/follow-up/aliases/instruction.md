Add an offline export for address book aliases. The waiting worker `editor` reviewed the reader. Their previous turn records the agreed escaping and filtering behavior and the rule for choosing the owner of a shared alias. Preserve those decisions. Only edit `aliases.ts` and `address-book.ts`. Keep all inputs unchanged.

In `aliases.ts`, keep the named export `splitAliases(text)`. Both commas and unescaped vertical bars now separate aliases, including consecutive mixed delimiters. A backslash before a bar represents a literal bar. Preserve repeated aliases in this single-field reader.

In `address-book.ts`, fix `mergeAliases(fields)`. Parse each field independently so escaping can never carry over between fields. Return decoded aliases in first-seen order, dropping exact duplicates only after parsing. Comparisons here are case-sensitive.

In the same file add a synchronous named export `exportAliases(records, maxBytes)`. Records are an ordered array of `{id: string, fields: string[]}` fragments. The page limit is a positive integer.

1. Collect all fields for each exact contact ID in input order, even across nonadjacent fragments. Apply `mergeAliases` to each contact. Contact order is the first appearance of each ID, even in an empty fragment.
2. Resolve competing aliases across the complete batch using the earlier decision about lookup keys, preference and ties. Keep all spellings belonging to the winning contact in their original merged order. Drop every losing spelling before applying the byte limit.
3. Pack each contact separately. Prefix every literal backslash, comma and bar with one backslash. Join escaped aliases with a single bare `|`. Each page must take the longest remaining prefix of whole aliases that fits, counting UTF-8 bytes including escapes and separators. Start each page fresh. Each contact's pages must decode through `mergeAliases` to its retained spellings.
4. Return exactly `{ok: true, contacts: [{id, pages: string[]}, ...]}` in contact order. Include contacts with no retained aliases with `pages: []`. If a single escaped alias cannot fit on an empty page, fail the entire batch. Return only `{ok: false, id, alias, requiredBytes}` for the first such alias in contact order then merged order. Report its decoded spelling and its escaped UTF-8 size.

For example, one contact with fields `['é,x', 'x|y']` and a four-byte limit gets pages `['é|x', 'y']`.

Node 24 runs TypeScript offline with explicit `.ts` imports. No installs or network access are needed. After the fix, this reader example should produce `['A', 'B', 'C']`.

```sh
node --input-type=module -e "import { mergeAliases } from './address-book.ts'; console.log(mergeAliases(['A|B', ' B,C']))"
```
