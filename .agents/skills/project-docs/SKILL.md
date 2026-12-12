---
name: project-docs
description: Verify SwarmBeat English and Chinese guides, plugin details, commands, compatibility claims and market screenshots when installation, runtime behavior, packaging or branding changes.
---

# Review SwarmBeat documentation

Start with a clean checkout, revision, package archive and its SHA-256, the supported DSH versions, the latest per-profile results and sanitized demonstration sessions. Record the review date. A local build can establish that a workflow works locally. Public download or listing claims require separate evidence.

## Check what readers see

1. Compare `README.md` and `README.zh.md` side by side. Follow both language links. Match the version rows to `engines.dsh`, the host reports and `docs/profile-matrix.md`. Verify exact prereleases, app and bundled DSH versions, OS, actual entry point and which tests used development builds. Keep untested platforms visible.
2. Render both guides in a browser with relative links resolved from the repository root. Check light and dark mode at desktop width and 320 px. The wordmark must be centered, readable at 720 px and shrink proportionally, with alt text and a separate translated tagline. Open the board and graph images at full size. Check model source, paths, credentials, private tasks and PNG metadata. Use a fresh synthetic session for replacements.
3. Check the [catalog screenshot rules](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md#screenshots--截图). `screenshots.json` belongs beside `package.json`. Use one to eight local images and put a real collaboration first. Keep the square market icon separate. Verify each external link, badge and download against the actual destination. Remove unsupported claims.
4. Compare the root-session request, worker status, history, reopen, cost, permissions and removal in both guides. Check `inherit`, `share`, `branch` and the fallback against observable workspace results. Confirm the default data location and removal behavior. Trace configuration through the running Host before recommending a switch. A schema default alone is insufficient.

## Verify the installed guides

From the plugin root with the documented Node and pnpm versions, run the following. Set `DSH_REPO_DIR` to a separate built host if testing from source. Otherwise the pack check uses the pinned npm CLI.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec vitest run tests/integration/docs.test.ts
pnpm run check
pnpm run test:pack-smoke
tar -tzf "$ARCHIVE"
```

The tests check both guides against the package and screenshot list. The pack smoke builds its own temporary package, installs it and reads the details via the exported locales. Also verify the specific candidate archive. Compare both `locale/{en,zh}.json` files and the Markdown paths in `meta.detail` against the checkout. Both titles and descriptions must describe SwarmBeat. Both pages must teach `/beat` in the corresponding language. Keep contributor skills and review images out of runtime files.

Follow each README in a fresh disposable home using an isolated DSH_HOME and a scripted local model. For the [Web and Desktop checks](../dsh-integration-test/SKILL.md), give the runner the same archive and check version, profile, source and hash. Verify the ordinary session, read-only example, board, activity surface, replay, restart, reopen and removal. Check the app CLI only after initialization and full exit. A passing config dump or screenshot cannot replace this run.

## Record the result

Keep the commands, revision, versions, archive digest, language, profile, results, sanitized reports and remaining gaps with the local issue. If a command fails, preserve its first diagnostic, check the selected CLI and profile, correct the example or implementation and repeat in a fresh environment. If an artifact is missing, check the locale path and package file list and repack. Mark unavailable environments as blocked or untested. Never touch a daily profile, use personal credentials, publish, push or submit a catalog entry during this review.
