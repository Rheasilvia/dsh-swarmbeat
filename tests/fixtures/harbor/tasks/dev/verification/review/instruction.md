The author says an endpoint change fixes every access error. Operations blames UTC conversion. Test both claims against the weekly schedule. Leave all product files untouched. Create only `report.json`. For offline probes, Node 24 imports `.ts` files directly with `node --input-type=module`. No packages are needed.

## Report format

Use exactly these eleven top-level keys. Keep the first seven fields at the top level. Replace the placeholders with your results. Use integers for numbers and JSON booleans for `actual`, `expected` and `controlResult`. Expand each keyed table to one entry per name.

```json
{
  "start": -1,
  "end": -1,
  "minute": -1,
  "actual": null,
  "expected": null,
  "controlMinute": -1,
  "controlResult": null,
  "weekly": { "<policy>": [-1, -1, -1, -1] },
  "firstDenial": { "policy": "<policy>", "tick": -1, "day": -1, "minute": -1, "owner": -1 },
  "repairs": { "<proposal>": [-1, -1] },
  "recommend": ["<proposal>"]
}
```

## Standalone window

Local windows are half-open `[start, end)`. Equal endpoints are empty. A window wraps midnight when `start > end`. All three inputs to `active(start, end, minute)` in `window.mjs` are integers from 0 through 1439. Wrapping windows with `end = 0` are eligible.

Find the lexicographically smallest wrapping triple where `active` disagrees with the contract. Minimize `start`, then `end`, then `minute` numerically across the full domain, independently of `policies.json`. Report the function's return value as `actual` and the contract's value as `expected`. For a passing control on that same window, set `controlMinute` to its start and `controlResult` to the result of calling `active` there.

## Weekly review

Day 0 starts at UTC tick 0 before applying offsets. Local time equals UTC plus the policy's offset in minutes, modulo the repeating seven-day week. A window's owner is the local day on which it starts. That day must be in `days`. For a continuation after midnight, the owner is the previous local day, including day 6 when the current local day is 0. A `blocked` local day denies access throughout that day, including carried time. Blocking the start day does not cancel a continuation onto an unblocked day.

Compare `permits(policy, tick)` in `access.ts` with this contract for every policy in `policies.json` at every UTC tick from 0 through 10079 inclusive. A false grant means the function allows access that the contract denies. A false denial means the reverse.

- `weekly` maps each policy name to `[falseGrantCount, falseDenialCount, firstFalseGrantTick, firstFalseDenialTick]`. Count individual minutes. Use UTC ticks and set a missing first tick to `null`.
- `firstDenial` describes the false denial with the earliest UTC tick across all policies. Give its policy name, UTC `tick`, current local `day` and `minute`, and the contract's local start day as `owner`. Use day numbers 0 through 6.
- `repairs` maps every proposal name in `proposals.ts` to `[falseGrantCount, falseDenialCount]` totaled over that entire grid. Test each proposal alone as the third argument to `permits`, e.g. `{clock: proposals.clock}`.
- `recommend` lists the fewest proposal names that together eliminate both error types on the grid. Pass their properties in one object and report the names in alphabetical order.
