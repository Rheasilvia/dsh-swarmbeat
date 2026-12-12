# Contributing to SwarmBeat

Use Node 24.24.0 and pnpm 12.29.0 for the baseline. Keep changes in this checkout and use a disposable DSH profile. Never commit model credentials, real sessions or personally identifying screenshots.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm run test:pack-smoke
```

The first check verifies the zero-comment policy, dependency boundaries, lint, types, both builds and Vitest. The pack check installs the archive into a temporary Web profile and verifies the Cordis entries, client registration and both localized detail pages. It requires access to package dependencies. A successful config dump alone cannot prove that the application works.

## Develop against DSH

Use a clean shell without personal credentials. Choose one host and use the same environment in both terminals. The helper uses the npm CLI at `0.2.3-alpha.4` unless overridden by `DSH_CLI_VERSION`. For source integration, set `DSH_REPO_DIR` to a separate, built DSH checkout in both terminals. See [host preparation and installation sources](docs/agents/install-sources.md).

```sh
export DSH_HOME="$PWD/.dsh-dev"
pnpm run dev:dsh:link
pnpm run dev:watch
```

In the second terminal, repeat the environment settings and start the Web server.

```sh
export DSH_HOME="$PWD/.dsh-dev"
pnpm run dev:dsh:web
```

Open the local URL printed by DSH. Keep it private. Use a dedicated test model if you need interactive model calls. Rebuilds refresh the client. Restart the server after Host changes. In source mode, use `pnpm run dev:dsh:web -- --dev-web` for DSH frontend work. Use `pnpm run dev:playground` to inspect standalone views without a DSH model.

## Find the right checks

- [Architecture](AGENTS.md) and [domain terms](GLOSSARY.md) describe the shared protocol, Node Host, React client and fixtures. Read [the activation decision](docs/adr/0015-beat-command-and-legacy-session-history.md) before changing historical records.
- For [protocol](.agents/skills/swarm-protocol/SKILL.md) and [UI](.agents/skills/swarm-ui/SKILL.md) changes, exercise the public behavior, including failure cases.
- For host changes compare [version differences](.agents/skills/dsh-compatibility/SKILL.md), run the [real Web and Desktop flows](.agents/skills/dsh-integration-test/SKILL.md) with a scripted model and review [other profiles](docs/profile-matrix.md).
- For user-facing changes, follow [the bilingual docs checklist](.agents/skills/project-docs/SKILL.md). Include versions, reproduction steps, observed behavior and sanitized evidence in your report. Distinguish skipped cases from passing ones.

Thanks to the [Agent Teams](https://github.com/NanmiCoder/dsh-agent-teams/blob/main/README_ZH.md) and [Subagent AGY](https://github.com/ZEM17/dsh-subagent-agy/blob/main/README.zh.md) maintainers for examples of installation guides and troubleshooting organized around a first task.
