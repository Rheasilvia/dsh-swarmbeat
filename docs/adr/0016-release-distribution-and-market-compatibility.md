# 0016. 正式版发布分发、依赖边界与 dsh-market 兼容契约

- **Status**: accepted
- **Date**: 2026-12-12

## 背景

`v0.1.0` 仅以 GitHub Pre-release 形式发布了离线 `.tgz`，尚未发布至 npm 或接入社区插件市场 `dsh-market`（目录源为 `awesome-dsh-plugin`）。在排查上架阻塞项时发现了三类难以事后静默修正的契约冲突：

1. **宿主依赖边界冲突**：`dsh-market` 的兼容判定不仅检查 `engines.dsh`，还会将 `dependencies` 中与宿主同属 `@deepseek-ai/dsh*` 锁步线的包按严格版本区间比对当前 DSH 宿主版本。`0.1.0` 在 `dependencies` 中声明了未使用的 `@deepseek-ai/dsh-brand: 0.2.3-alpha.4`，会导致 `dsh-market` 在其他所有已验证 DSH 版本上将其判为不兼容并拒绝安装；同时 `@deepseek-ai/schemastery` 锁定在旧 alpha 版本，与 `awesome-dsh-plugin` 建议官方包走 `peerDependencies` 的规范不符。
2. **宿主版本覆盖与预发布匹配规则**：node-semver 要求预发布版本的 `major.minor.patch` 元组显式出现在比较分支中，否则会静默排除预发布宿主；同时上游已发布 `0.3.0-rc.1`（npm `next`）。
3. **三方产物一致性与可追溯分发**：`dsh-market` 优先通过 npm 安装与检测更新，且 DSH 原生「发现」社区索引仅收录已发布至 npm 的条目；同时 GitHub `/releases/latest` 仅指向正式 Release，npm OIDC Trusted Publishing 也要求包先存在于 npm 仓库后再绑定工作流。

## 决策

- **版本递进与不可变标签**：保留 `v0.1.0` 作为历史 Pre-release 不覆写，将修复依赖边界并扩展兼容矩阵后的首个正式稳定发行版定为 `0.1.1`。
- **严格的 `@deepseek-ai/*` 依赖边界**：禁止任何 `@deepseek-ai/dsh*` 锁步包出现在 `dependencies`（由发布校验脚本机械化拦截）；移除未使用的 `@deepseek-ai/dsh-brand`，将 `@deepseek-ai/schemastery` 迁入 `peerDependencies`（覆盖 `^3.19.0 || ^3.20.0-alpha.3`）并在全部非 GUI 配置档案实测验证。
- **显式 2 个 RC 宿主兼容矩阵（声明即验收）**：`engines.dsh` 与宿主 `peerDependencies` 显式收敛为 RC 版本 `0.2.2-rc.5 || 0.3.0-rc.1`（可选 `dsh-session-store` 为 `0.3.0-rc.1`），以 2 个 RC 宿主 × 3 平台的 6 个 CI job（12 组跨平台客户端验收）及 11 组非 GUI 配置档案验收作为发版前自动闸门，并以 `0.3.0-rc.2` 作为未支持版本拒绝测试基线，避免在历史 alpha 宿主上消耗过量 Actions 并发并保持“凡声明必全平台验收”。
- **双渠道同包 + 溯源发布**：采用「npm 正式发布（带 `--provenance`）+ GitHub 正式 Release（同份 `.tgz` 与 `.sha256`）+ `awesome-dsh-plugin` 单文件 YAML 投稿（`workflow` 分类、GitHub 托管方形位图 `icon`、省略 `tarball:` 由 `probe-npm` 自动关联 npm）」。首次建包通过手动 `--tag prerelease` 占名，正式版由带 `release` Environment 人工审批的独立工作流在单次运行内完成冻结、12 组跨平台验收与双渠道发布（优先使用 `release` 环境 `NPM_TOKEN` Secret，移除 Secret 后无缝回退 OIDC Trusted Publishing），保证验收、npm 与 GitHub Release 三方字节一致。
- **单图深色圆角横幅**：README 顶部改用单一深色圆角画布横幅 SVG 替代 `<picture>` 媒体查询，消除 GitHub 主题与系统暗色错配、`npmjs.com` 永久白底隐身及 `dsh-market` 渲染差异；Playground 保留原有透明浅/深字标。

## 权衡与备选方案

- **仅 GitHub Release 无版本 `tarball:`（不发 npm）**：虽可配合 `/releases/latest/download/dsh-swarmbeat.tgz` 启用 `dsh-market` 自动更新，但无法获得近 30 天下载量统计，也会被排除在 DSH 原生「发现」索引之外，故未采纳。
- **在 CI 矩阵中保留历史 alpha 宿主（`0.2.3-alpha.4`、`0.3.0-alpha.1`）以维持 4 宿主 24 组矩阵**：会使每轮发布触发 12 个跨平台构建/Electron job，耗时与 Actions 并发压力翻倍，且历史 alpha 并非正式版目标基线；最终收敛为仅面向 RC 线（`0.2.2-rc.5` 与 `0.3.0-rc.1`），并同步收敛 `engines.dsh` 保持“声明即验收”。
- **README 使用 `#gh-light-mode-only` / `#gh-dark-mode-only` 锚点**：可绕过 GitHub `<themed-picture>` 失效问题，但会在 `npmjs.com` 等非 GitHub 渲染器中同时画出两张叠放 Logo，故改用单图深色圆角横幅。

## 影响

- 后续新增支持的 DSH 版本均须按显式 `||` 枚举更新，并纳入跨平台验收矩阵与负向拒绝检查。
- `main` 分支清理历史 `.scratch/` 文件并配置忽略规则（保留 `.gitkeep`），发布验收单测不再依赖 `.scratch/` 静态证据文件。
- 首次发布仍需维护者通过交互式向导完成一次性 npm 占名、Trusted Publisher 绑定、`release` Environment 审批与 `awesome-dsh-plugin` PR 提交。
