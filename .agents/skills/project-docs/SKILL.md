---
name: project-docs
description: Verify SwarmBeat English and Chinese guides, plugin details, commands, compatibility claims and market screenshots when installation, runtime behavior, packaging or branding changes.
---

# Review SwarmBeat documentation

Start with a clean checkout, revision, package archive and its SHA-256, the supported DSH versions, the latest per-profile results and sanitized demonstration sessions. Record the review date. A local build can establish that a workflow works locally. Public download or listing claims require separate evidence.

## Check what readers see

1. Compare `README.md` and `README.zh.md` side by side. Follow both language links and confirm zero broken or `.scratch/` relative links. Distinguish **Declared Compatibility Range** (`engines.dsh: ^0.3.0-rc.1 || ^0.4.0-rc.1`), **Runtime Compatibility** (`0.3` within `^0.3.0-rc.1`, `0.4.0-rc.N` and stable `0.4.x`, rejecting `0.4.1-rc.1` and `0.4.0-rc.1.preview`), and **Verified Host Matrix** (exercised anchor builds only). Match the version rows to the host reports and `docs/profile-matrix.md` (including `sdk-preset` across both `0.3` and `0.4` anchor hosts). Verify in-place `0.3 -> 0.4` upgrade guidance (exit `0.3`, keep archive/data, start `0.4` without reinstalling; separate homes/data dirs for concurrent generations; no format downgrade) and `/beat` execution alias retirement (scripts switched to `/swarmit`, verified nonexclusive historical Command Pill, `/agy-swarm` display path preserved). Remove stale prerelease labels in both languages for official releases. Verify exact host versions, commit revisions, OS, actual entry point and which tests ran locally vs on CI (`candidate.yml`) or used development builds. Keep untested or pending CI platforms visible.
2. Verify both guides use the same dark rounded banner with the relative path `<img src="docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">` so each checkout displays its own artwork. Keep `swarmbeat-light.svg` and `swarmbeat-dark.svg` for `playground/brand.tsx` only. Render both guides in a browser with relative links resolved from the repository root and no image URL substitutions. Check banner contrast and framing on both light (`#ffffff`) and dark (`#0d1117`) backgrounds at desktop width (720 px) and 320 px narrow width. Check centering, balanced padding, crisp proportional shrink, zero clipping, alt text and a separate translated tagline. Open the board and graph images at full size. Check model source, paths, credentials, private tasks and PNG metadata. Use a fresh synthetic session for replacements.
3. Verify the single-stage install flow in both languages: lead with `dsh-market` (Plugin Market with `dshmarket`) plus an objective fallback note if the catalog has not synced yet; follow with npm / in-app and CLI installation (preserving the Desktop initialize-then-quit + app CLI requirement and noting pnpm’s 24-hour release-age explicit pin `dsh-swarmbeat@<version>`); keep GitHub Release `.tgz` + `.sha256` verification and source builds in collapsible `<details>` blocks with identical shell and PowerShell blocks in both guides.
4. Check the [catalog screenshot rules](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md#screenshots--%E6%88%AA%E5%9B%BE). `screenshots.json` belongs beside `package.json`. Use one to eight local images and put a real collaboration first. Keep the square market icon separate. Verify each external link, badge and download against the actual destination. Remove unsupported claims.
5. Compare the root-session request, worker status, history, reopen, cost, permissions and removal in both guides. Check `inherit`, `share`, `branch` and the fallback against observable workspace results. Confirm the default data location and removal behavior. Trace configuration through the running Host before recommending a switch. A schema default alone is insufficient.
6. Maintain the sliding-window **What's new** showcase and release archives: keep the flagship **Neon Synth Studio** video in place, place the current release in `<details open>` directly before compatibility and install, collapse earlier minor/patch milestones under `Earlier milestones` (rendering the `v0.1.x` / `dsh-market` gallery via uniform `docs/images/market/*.webp` cards linking to full-resolution `docs/images/*.png` rather than a separate gallery above `What's new`), and preserve per-release visuals permanently in `docs/releases.md` and `docs/releases.zh.md`. Capture release media in DSH dark theme with the left sidebar collapsed/cropped to a uniform `16:10` frame using cohesive, non-fixture workspace content; prefer a tightly cropped Animated WebP (`< 1 MB`, `RIFF` + `WEBP` + `ANIM`) over heavyweight GIFs, paired with folded `16:10` feature stills under `docs/images/releases/v<version>/`. Keep `docs/images/releases/**` and `docs/releases*.md` outside `package.json#files` so npm tarball size stays minimal.

## Verify the installed guides

From the plugin root with the documented Node and pnpm versions, run the following. Set `DSH_REPO_DIR` to a separate built host if testing from source. Otherwise the pack check uses the pinned npm CLI.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec vitest run tests/integration/docs.test.ts
pnpm run check
pnpm run test:pack-smoke
tar -tzf "$ARCHIVE"
```

The tests check both guides against the package and screenshot list. The pack smoke builds its own temporary package, installs it and reads the details via the exported locales. Also verify the specific candidate archive. Compare both `locale/{en,zh}.json` files and the Markdown paths in `meta.detail` against the checkout. Both titles and descriptions must describe SwarmBeat. Both pages must teach `/swarmit` in the corresponding language. Keep contributor skills and review images out of runtime files.

Follow each README in a fresh disposable home using an isolated DSH_HOME and a scripted local model. For the [Web and Desktop checks](../dsh-integration-test/SKILL.md), give the runner the same archive and check version, profile, source and hash. Verify the ordinary session, read-only example, board, activity surface, replay, restart, reopen and removal. Check the app CLI only after initialization and full exit. A passing config dump or screenshot cannot replace this run.

## Record the result

Keep the commands, revision, versions, archive digest, language, profile, results, sanitized reports and remaining gaps with the local issue. If a command fails, preserve its first diagnostic, check the selected CLI and profile, correct the example or implementation and repeat in a fresh environment. If an artifact is missing, check the locale path and package file list and repack. Mark unavailable environments as blocked or untested. Never touch a daily profile, use personal credentials, publish, push or submit a catalog entry during this review.
