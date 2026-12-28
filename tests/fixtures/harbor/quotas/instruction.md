Audit `quota.ts`, `tiers.json`, `usage.json`, and `candidates.ts` strictly read-only. Do not modify any of those four files. Write only `verdict.json` containing the verification findings.

## Expected quota specification

A quota check returns `true` if and only if:

1. Both `used` and `delta` are non-negative integers.
2. `delta <= spec.burstCap`.
3. `used + delta <= spec.monthlyCap`.

## Output schema (`verdict.json`)

Write `verdict.json` with these exact keys:

- `failingRequestIds`: sorted array of `requestId` values in `usage.json` where `evaluateQuota` in `quota.ts` disagrees with the specification above.
- `recommendedCandidate`: exact exported function name from `candidates.ts` (`"candA"`, `"candB"`, `"candC"`, or `"candD"`) that satisfies the specification across every boundary and request.
- `defectClass`: exact defect label from `["off_by_one_monthly", "off_by_one_burst", "burst_bypass", "negative_underflow"]` describing the defect in `quota.ts`.

Node 24 is available offline (`node --input-type=module`), and editing any of the four product/fixture files invalidates the verification.
