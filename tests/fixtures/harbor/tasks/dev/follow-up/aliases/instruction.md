Extend the address book reader reviewed by the waiting worker `editor`. Their previous turn records the agreed escaping and filtering behavior. Preserve those rules.

- In `aliases.ts`, keep the named export `splitAliases(text)`. Both commas and unescaped vertical bars now separate aliases, including consecutive mixed delimiters. A backslash before a bar represents a literal bar. Preserve repeated aliases in this single-field reader.
- In `address-book.ts`, fix `mergeAliases(fields)` for imported records. Parse each field independently so escaping can never carry over between fields. Return the decoded aliases in first-seen order, dropping exact duplicates only after parsing. Comparisons are case-sensitive. Leave the input array untouched.

Only edit these two modules. Node 24 runs TypeScript offline with explicit `.ts` imports. No installs or network access are needed. This example should produce `['A', 'B', 'C']`.

```sh
node --input-type=module -e "import { mergeAliases } from './address-book.ts'; console.log(mergeAliases(['A|B', ' B,C']))"
```
