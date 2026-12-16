The author says an endpoint change fixes every access error. Operations blames UTC conversion. Test all claims against the weekly schedule including grace extensions, UTC maintenance windows, and post-block quiet minutes. Leave all product files untouched. Create only `report.json`. For offline probes, Node 24 imports `.ts` files directly with `node --input-type=module`. No packages are needed.

## Report format

Use exactly these thirteen top-level keys. Keep the first seven fields at the top level. Replace the placeholders with your results. Use integers for numbers and JSON booleans for `actual`, `expected` and `controlResult`. Expand each keyed table to one entry per name.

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
  "firstGrant": { "policy": "<policy>", "tick": -1, "day": -1, "minute": -1, "owner": -1 },
  "longestDenialStreak": { "policy": "<policy>", "startTick": -1, "length": -1 },
  "repairs": { "<proposal>": [-1, -1] },
  "recommend": ["<proposal>"]
}
```

## Standalone window

Local windows are half-open `[start, end)`. Equal endpoints are empty. A window wraps midnight when `start > end`. All three inputs to `active(start, end, minute)` in `window.mjs` are integers from 0 through 1439. Wrapping windows with `end = 0` are eligible.

Find the lexicographically smallest wrapping triple where `active` disagrees with the contract. Minimize `start`, then `end`, then `minute` numerically across the full domain, independently of `policies.json`. Report the function's return value as `actual` and the contract's value as `expected`. For a passing control on that same window, set `controlMinute` to its start and `controlResult` to the result of calling `active` there.

## Weekly review

Day 0 starts at UTC tick 0 before applying offsets. Local time equals UTC plus the policy's offset in minutes, modulo the repeating seven-day week (10080 minutes).

Each policy has base duration `(end - start + 1440) % 1440`. Equal endpoints (`start === end`) are empty and receive no grace. Otherwise the effective duration is `Math.min(1440, baseDuration + grace)` starting at local `(day, start)`. A window's `owner` is the local day on which it starts, and that day must be in `days`. When `start + effectiveDuration > 1440`, carried local minutes `[0, start + effectiveDuration - 1440)` on the next local day still belong to the previous local day `(day + 6) % 7` (even if `start < end` and `grace` caused the midnight crossing). Blocking a local day denies all minutes on that day (including carried time), and when `postBlockQuiet > 0`, also denies local minutes `[0, postBlockQuiet)` on the immediately following local day `(b + 1) % 7` for every blocked day `b`. Blocking the start day does not cancel a continuation onto an unblocked day outside `postBlockQuiet`.

Each policy's `maintenance` array specifies **UTC** week-minute half-open intervals `[start, end)` in `0..10079`, wrapping modulo `10080` when `start > end` (`tick >= start || tick < end`); equal endpoints are empty. Any UTC tick inside any maintenance interval is denied.

Compare `permits(policy, tick)` in `access.ts` with this contract for every policy in `policies.json` at every UTC tick from 0 through 10079 inclusive. A false grant means the function allows access that the contract denies. A false denial means the reverse.

- `weekly` maps each policy name to `[falseGrantCount, falseDenialCount, firstFalseGrantTick, firstFalseDenialTick]`. Count individual minutes. Use UTC ticks and set a missing first tick to `null`.
- `firstDenial` describes the false denial with the earliest UTC tick across all policies (tie-break by alphabetical `policy` name). Give its policy name, UTC `tick`, current local `day` and `minute`, and the contract's local start day as `owner` (0 through 6).
- `firstGrant` describes the false grant with the earliest UTC tick across all policies (tie-break by alphabetical `policy` name). Give its policy name, UTC `tick`, current local `day` and `minute`, and `owner` as the owning local start day (0 through 6) if some allowed start day in `days` has an effective window covering `(day, minute)`, or `null` otherwise.
- `longestDenialStreak` gives `{ policy, startTick, length }` for the longest contiguous run of consecutive UTC ticks (wrapping modulo `10080`) of false denials for a single policy. Tie-break by smallest `startTick` (`0..10079`), then alphabetical `policy` name (if all 10080 ticks fail, `startTick: 0, length: 10080`).
- `repairs` maps every proposal name in `proposals.ts` to `[falseGrantCount, falseDenialCount]` totaled over that entire grid. Test each proposal alone as the third argument to `permits`, e.g. `{clock: proposals.clock}`.
- `recommend` lists the fewest proposal names that together eliminate both error types on the grid. Pass their properties in one object (note `owner` takes precedence over `ownerNaive` if both are present) and report the names in alphabetical order.
