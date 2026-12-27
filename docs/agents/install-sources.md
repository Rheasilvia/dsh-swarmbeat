# Verify SwarmBeat installation sources

For a released version, download the prebuilt `.tgz` and its `.sha256` from [SwarmBeat releases](https://github.com/Rheasilvia/dsh-swarmbeat/releases). Verify the checksum as described in the [installation guide](../../README.md) and use that archive for the binary tests. GitHub’s automatic source archives omit `lib/`.

Use a trusted SwarmBeat checkout on Linux with Git, Node 24.24.0, pnpm 12.29.0 and an executable npm installation of `@deepseek-ai/dsh@0.3.0-rc.5` or `@deepseek-ai/dsh@0.4.0-rc.1` on PATH. Set `DSH_BIN` to an absolute CLI path to select a specific anchor installation. To repeat the test with the package manager version used by these Desktop releases, put pnpm 11.28.5 first on PATH and reuse the same tarball across both anchors.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
pack_dir="$(mktemp -d)"
pnpm pack --ignore-scripts --pack-destination "$pack_dir"
DSH_REPO_DIR=../deepseek-harness node scripts/test-install-sources.ts "$pack_dir"/*.tgz
```

`DSH_REPO_DIR` points to a **built** DSH checkout. The test invokes its `apps/cli/lib/bin.js` in an isolated working directory. Leaving the variable unset skips this extra source-host check. To reproduce either anchor baseline without writing to an adjacent repository, clone `dsh-v0.3.0-rc.5` or `dsh-v0.4.0-rc.1` into a temporary directory with `git clone --local --no-hardlinks --single-branch --branch <tag>`. In the copy, use pnpm 11.28.5 to run `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm run build:artifacts`.

The test uses `dsh plugin --profile web add` in a new temporary home for each row. It prints the Git commit and archive SHA-256. Run against a clean commit when collecting release evidence. The local registry and HTTP server bind to loopback. They serve the candidate archive, with synthetic registry metadata for the exact version. Dependencies can still download from npm. No model account or publication is needed.

| Input                             | What to expect                                                                                                                                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exact registry version            | The local registry serves the metadata and tarball. The profile pins the version and the lockfile contains the candidate integrity hash.                                                                                                             |
| HTTP URL or absolute tarball path | Both install the prebuilt archive. No SwarmBeat source build is required.                                                                                                                                                                            |
| Built directory                   | The profile links to the checkout. Keep its built files and dependencies available. Repeat with the built DSH checkout for the second host.                                                                                                          |
| Git commit                        | The source comes from local Git at HEAD with no tracked `lib` or `node_modules`. The first attempt must report `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`. The test approves only the exact local URL and commit in the temporary profile, then retries. |

Only approve a reviewed Git revision. For a manual install, inspect the exact key pnpm prints and set that entry to `true` under `allowBuilds` in the target profile's `pnpm-workspace.yaml`. The Git build installs development dependencies. This repository allows `esbuild` and runs `prepare` to generate declarations and the Host and client bundles. Husky runs only when a Git directory is present. If scripts cannot run or the installed pnpm is older, use a trusted prebuilt archive.

A passing row verifies the installed package and profile, starts Web, checks the authenticated Swarm HTTP response and fetches the single dynamic client module in the live boot roster. It removes the plugin, restarts Web and verifies the route and client are gone before deleting the temporary home. pnpm 11.28.5 can leave an inactive directory symlink after removal. The test reports this separately and checks that it points to the original checkout. Browser interaction, Desktop and public GitHub, Release and npm downloads require their own evidence.
