<p align="center">
  <img src="docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">
</p>
<p align="center"><strong>多智能体并行协作，进展一目了然。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文 · <a href="#版本新特性">版本新特性</a> · <a href="#安装">安装</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.6">v0.3.6</a></p>

https://github.com/user-attachments/assets/0bbba479-922d-4fee-983b-d16badf683a2

**Neon Synth Studio** · 22 秒 · 1080p · 中英字幕<br>
打开声音，听听五名智能体协作搭建的网页合成器。

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）里用 `/swarmit` 说出目标，SwarmBeat 就会自动分工，让多个智能体同时开工。你可以在对话里随时补充需求，在看板上回放每次交接。

> **为什么叫 `/swarmit`？** 名字来自 xQc 的 vibe coding 直播：他一边喊着 “SWARM IT!” 一边放出一堆子代理，结果大家互相踩掉了改动。SwarmBeat 给每个成员划清角色，把交接记录留在可回放的消息板上。`/beat` 执行别名已退役，请改用 `/swarmit`。

## 版本新特性

<details open>
<summary><strong>v0.3.6 · DSH 0.4 会话生命周期、舞台代码视图与多目录防护</strong></summary>

- **统一接管归档、停机与永久删除。** 归档准入时准确上报未完成协作的活跃工作；停机时在 3 秒窗口内并行释放子代理句柄并保留重启恢复；永久删除时清理看板、SQLite 记录与干净私有根目录，同时保守留存脏私有工作区并告警。
- **舞台显式预览代码与多文件 Diff。** 支持通过 `stage_artifact` 显式发布源码与 `.diff`/`.patch`（新增「代码」过滤分组且不参与被动监听），在 DSH 0.4 复用原生 `code.viewer`，配备 28px Diff 统计条、Hunk 跳转、多文件浮层索引与 DSH 0.3 无依赖回退。
- **多目录工作区前置拒绝。** 在 DSH 0.4 多目录环境下，分配 `branch`/`share` 工作区前即刻报错并引导改用 `inherit` 或单目录工作区。

[查看 v0.3.6 版本记录](docs/releases.zh.md#v036)

</details>

<details>
<summary><strong>v0.3.x 往期更新</strong></summary>

- [v0.3.5](docs/releases.zh.md#v035) 加固舞台启动扫描、纯元数据变更与大工作区的被动发现边界，并区分中文自动发现标签。

- [v0.3.4](docs/releases.zh.md#v034) 新增显式收件人投递、私有工作区隔离、独立评审预留与低噪停滞监控。
- [v0.3.3](docs/releases.zh.md#v033) 支持从 DSH 0.3 原地升级至 0.4，增加工作区检查，启动命令从 `/beat` 切换到 `/swarmit`。
- [v0.3.2](docs/releases.zh.md#v032) 支持按根会话设置执行模型、按需加载技能，并改进键盘操作。

</details>

<details>
<summary><strong>v0.3.0：宿主权威任务、显式角色治理、投递回执与全新看板交互（5 张）</strong></summary>

- **概览与治理**（[ADR-0032](docs/adr/0032-plan-c-reliability-tasks-and-explicit-roles.md)）：宿主权威任务（`GET /api/agy-swarm/tasks`）配备分段进度条、默认折叠的已完成议题手风琴、「看讨论 (N)」直达消息板聚焦、默认折叠的「叙述者解读」，以及用于三模式停滞监控（`off` / `passive` / 单一目标 `active`）的紧凑页眉「停滞提示」胶囊。
- **消息板与投递回执**：内联议题胶囊、带「退出聚焦」的议题聚焦条、按发帖时 `addressed_members` 判定的同行方向切换（`发出的 / 收到的 / 往来`），以及可展开的逐收件人「回执」抽屉（`GET /api/agy-swarm/messages/delivery`）。
- **关系图与回放**：「提及」按议题分组扇区、审阅员角标与弱化已退场节点；「蜂巢」议题六边形与检查器「按议题筛选」；融合历史回看（`#N/M` 与「返回实时」）的单行传输栏，接入分页检查点历史接口（`GET /api/agy-swarm/history`）。
- **成员、舞台与可靠性**：五种公开角色标签与「活跃 / 已退场 / 已终止」分组（`swarm{action:"retire"}`，修复 DSH Desktop `0.3.0-rc.5` 下空闲/离线成员退场停机确认缺陷）、隔离未验证警示、绑定生成 ID 的单次终局裁决、`request_id` 幂等、单写租约、断写日志隔离与损坏元数据 HTTP `503` 保全。

<p align="center">
  <a href="docs/images/releases/v0.3.0/plan-c-showcase.webp"><img src="docs/images/releases/v0.3.0/plan-c-showcase.webp" width="100%" alt="SwarmBeat v0.3.0 DSH Desktop 深色实拍演示：概览议题、消息板回执、蜂巢回放、提及扇区与成员角色"></a>
</p>
<p align="center"><em>DSH Desktop <code>0.3.0-rc.5</code> 深色主题实拍：概览议题手风琴、消息板聚焦与投递回执、蜂巢回放、提及扇区与成员退场分组。</em></p>
<p align="center">
  <a href="docs/images/releases/v0.3.0/overview-threads.png"><img src="docs/images/releases/v0.3.0/overview-threads.png" width="48%" alt="概览页：宿主权威目标、分段进度条、折叠的已完成议题与展开的进行中议题"></a>
  <a href="docs/images/releases/v0.3.0/board-thread-receipts.png"><img src="docs/images/releases/v0.3.0/board-thread-receipts.png" width="48%" alt="消息板：同行方向切换、议题聚焦条、内联议题胶囊与展开的投递回执抽屉"></a>
</p>
<p align="center">
  <a href="docs/images/releases/v0.3.0/graph-hive-replay.png"><img src="docs/images/releases/v0.3.0/graph-hive-replay.png" width="48%" alt="蜂巢图回看历史截点 #8/9，显示返回实时按钮与按议题筛选检查器"></a>
  <a href="docs/images/releases/v0.3.0/members-roles-retired.png"><img src="docs/images/releases/v0.3.0/members-roles-retired.png" width="48%" alt="成员页：活跃成员角色标签与弱化展示的已退场分组"></a>
</p>

</details>

<details>
<summary><strong>v0.2.3：高韧性多路复用消息板流与非阻塞宿主 I/O</strong></summary>

完整说明见[版本记录（`v0.2.3`）](docs/releases.zh.md#v023)。

</details>

<details>
<summary><strong>v0.2.2：权威实时舞台同步与协作结束隔离</strong></summary>

完整说明见[版本记录（`v0.2.2`）](docs/releases.zh.md#v022)。

</details>

<details>
<summary><strong>v0.2.1：紧凑概览画廊、三层舞台浏览器与自动发现加固（5 张）</strong></summary>

完整说明与截图见[版本记录（`v0.2.1`）](docs/releases.zh.md#v021)。

</details>

<details>
<summary><strong>历史版本（v0.2.0 与 v0.1.x）：实时舞台、消息板、蜂巢、提及、概览、设置与 Neon Synth Studio（8 张）</strong></summary>

- [v0.2.0](docs/releases.zh.md#v020)：实时舞台画中画与看板「舞台」页（HTML/Canvas、3D `three`、Mermaid、Markdown `MarkdownText`、CSV/TSV、JSON、PDF 与音视频只读查看器）、「引用到输入框」草稿追加，以及按 `Tab` 填入的协调者/叙述者追问建议。
- [v0.1.9](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.9)：概览页支持折叠里程碑、会话侧栏合并为单行汇总、关系图改用双环错落排布、加固工作区清理，并适配 DSH `0.3.0-rc.4`。
- [v0.1.8](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.8)：关系图支持滚轮缩放和平移，放大蜜蜂角色头像，补充 `dsh-market` 六视图画廊。
- [v0.1.7](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.7)：概览页展示各成员 Token 用量和缓存命中率，配置浮层随窗口高度自适应，新增 Neon Synth Studio 协作示例。
- [v0.1.6](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6)：主命令改为 `/swarmit`（废弃 `/beat`），新增对话内 `/swarmit settings` 写回 `cordis.patch.yml`，支持多频道消息板（`@#channel`）、唤醒校准和重启恢复。
- [v0.1.0](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.0) 至 [v0.1.5](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.5)：共享只读消息板、蜂巢与提及回放、成员会话跳转、`share` 和 `branch` 工作区、显式 `fork` 以及冷恢复修复。

<p align="center">
  <a href="docs/images/board.png"><img src="docs/images/market/board.webp" width="48%" alt="Neon Synth Studio 主对话和右侧看板上的交接消息"></a>
  <a href="docs/images/synth.png"><img src="docs/images/market/synth.webp" width="48%" alt="五名智能体协作搭出的 Neon Synth Studio 网页合成器"></a>
</p>
<p align="center">
  <a href="docs/images/hive.png"><img src="docs/images/market/hive.webp" width="48%" alt="协调者和五名成员组成的蜂巢视图"></a>
  <a href="docs/images/graph.png"><img src="docs/images/market/graph.webp" width="48%" alt="停在第 15 条消息的提及关系回放图"></a>
</p>
<p align="center">
  <a href="docs/images/overview.png"><img src="docs/images/market/overview.webp" width="48%" alt="概览页里的分工卡片、Token 统计和里程碑"></a>
  <a href="docs/images/members.png"><img src="docs/images/market/members.webp" width="48%" alt="成员页里的模型、工作区、已读游标和状态"></a>
</p>
<p align="center">
  <a href="docs/images/session.png"><img src="docs/images/market/session.webp" width="48%" alt="会话侧栏里的完成状态和成员对话入口"></a>
  <a href="docs/images/settings.png"><img src="docs/images/market/settings.webp" width="48%" alt="对话内 /swarmit settings 设置并发上限和默认工作区"></a>
</p>
<p align="center"><em><code>v0.1.x</code> 与 Neon Synth Studio 的核心画面，点任意卡片可看原图。</em></p>

</details>

完整版本记录和截图见 [版本记录](docs/releases.zh.md) 与 [GitHub Releases](https://github.com/Rheasilvia/dsh-swarmbeat/releases)。

## 选择 DSH 版本

桌面端请查看应用内置的 DSH 版本，Web 端运行 `dsh --version`。单个 SwarmBeat 安装包可同时运行于 DSH `0.3` 与 `0.4`，启动时自动选择对应的运行时适配器。

- **声明兼容范围**：`^0.3.0-rc.1 || ^0.4.0-rc.1`。
- **运行时兼容性**：DSH `0.3` 沿用 `^0.3.0-rc.1` 策略并加载 `0.3` 适配器；DSH `0.4` 仅对 `0.4.0-rc.N`（`N` 为正整数）与正式 `0.4.x` 激活 `0.4` 适配器。`0.4.1-rc.1`、`0.4.0-rc.1.preview` 等版本即使被安装器放行，在运行时仍保持未激活；版本缺失、格式异常或冲突时同样保持未激活。
- **已验证宿主矩阵**（仅列出实测锚点构建）：

| DSH          | 宿主提交       | Web（`darwin-arm64`） | Desktop（`darwin-arm64`） | 查看工作者的位置          |
| ------------ | -------------- | --------------------- | ------------------------- | ------------------------- |
| `0.3.0-rc.5` | `42235f1263a2` | 通过                  | 通过（源码构建）          | 会话面板 → 各成员的活动项 |
| `0.4.0-rc.1` | `a27af8b2726e` | 通过                  | 通过（源码构建）          | 会话面板 → 各成员的活动项 |

<details>
<summary>验证范围、0.3 → 0.4 原地升级与非 GUI 配置档案（12 组）</summary>

本地 macOS（`darwin-arm64`）使用同一份冻结候选包和本机脚本化模型，在两个固定锚点（`0.3.0-rc.5` @ `42235f1263a2` 与 `0.4.0-rc.1` @ `a27af8b2726e`）上通过了 Web、源码构建 Electron Desktop、兼容性门禁、打包冒烟，以及真实双锚点加载器、Fork、OS 执行边界与 `0.3 → 0.4` 原地升级测试。Linux（`linux-x64`）与 Windows（`win32-x64`）跨平台矩阵会在发布前于 GitHub Actions 通过 [`.github/workflows/candidate.yml`](.github/workflows/candidate.yml) 执行。桌面端测试仅覆盖开发构建，未验证官方安装程序。

**从 DSH `0.3` 原地升级至 `0.4`**：先完全退出 DSH `0.3`，保留已安装的 SwarmBeat 插件包和原有数据目录，无需重装即可直接启动 DSH `0.4`。仅升级 DSH 无需转换消息板格式：未完成的消息板会自动恢复、人工暂停状态得以保留，已完成的消息板保持原结束序号直到显式使用 `/swarmit` 重开。如需同时运行 `0.3` 与 `0.4`，必须为两个代际分配独立的 `DSH_HOME` 与独立的解析后消息板目录（仅区分配置档案名仍可能共享数据）。不支持用旧版本软件读取新版存储格式（格式降级）。

升级时请保留每名工作者原有的 `share` 副本或 `branch` 工作树。副本丢失、Git 工作树关联失效或实际可写范围超出分配的工作区时，两代宿主都会保留成员记录并阻止该成员执行。请先恢复原文件和 Git 关联，再重试。旧会话如果同时获得了原项目的写权限，请先检查其授权范围。

`headless`、`acp`、`sdk`、`sdk-minimal`、`sdk-preset` 和仅含基础服务的自定义配置档案均在 `0.3.0-rc.5` 与 `0.4.0-rc.1` 通过本地 `darwin-arm64` 安装、核心加载和卸载检查（共 12 组非 GUI 检查；Linux x64 CI 矩阵由 `candidate.yml` 执行）。这些检查未启动协作，文本通道可能把 `/swarmit` 直接发给模型。[查看服务矩阵](docs/profile-matrix.md)。

</details>

## 安装

### 插件市场（`dsh-market`）

在已安装 `dshmarket` 的 DSH Web 或 Desktop 中：

1. 打开「插件 → 插件市场」。
2. 搜索 `dsh-swarmbeat`，点击「安装」并启用。
3. 如有提示，重启应用。

若市场目录尚未同步，可直接通过下方的 npm 包名或 GitHub Release 压缩包安装。

### DSH 桌面端与 Web（应用内安装）

在 DSH Desktop（桌面端）或 DSH Web（`dsh web`）中直接通过图形界面安装，无需打开终端：

1. 打开「插件 → 添加插件 → 安装第三方插件」。
2. 在「包名或地址」中输入 `dsh-swarmbeat`，点击「安装」。
3. 核对 `dsh-swarmbeat` 和版本后，选择「立即启用」。
4. 如有提示，重启应用。`desktop` 与 Web 使用独立的配置档案。

> 新版本发布后 24 小时内，pnpm 的发布时长限制可能跳过未指定版本的安装；此时请显式使用 `dsh-swarmbeat@0.3.6`。

### CLI 安装（Web 与 Desktop）

通过 Web CLI 安装时，先停止运行中的服务，确认 PATH 中有对应版本的 DSH CLI（例如 `@deepseek-ai/dsh@0.3.0-rc.5` 或 `@deepseek-ai/dsh@0.4.0-rc.1`）和 pnpm，重启时保持 `DSH_HOME` 一致。

```sh
dsh --version
dsh plugin --profile web add dsh-swarmbeat
dsh plugin --profile web list
dsh web
```

通过 Desktop CLI 安装时，先打开一次应用初始化配置档案，再**完全退出**。使用应用自带的 CLI，先核对版本。独立安装的 npm CLI 无法管理这个保留档案。安装后重新打开桌面应用。

```sh
dsh --version
dsh plugin --profile desktop list
dsh plugin --profile desktop add dsh-swarmbeat
```

<details>
<summary>通过 GitHub Release 压缩包安装（.tgz + SHA-256）</summary>

将 [dsh-swarmbeat-0.3.6.tgz](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.3.6/dsh-swarmbeat-0.3.6.tgz) 和 [dsh-swarmbeat-0.3.6.tgz.sha256](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.3.6/dsh-swarmbeat-0.3.6.tgz.sha256) 下载到同一目录。`.tgz` 是可直接安装的插件包。GitHub 自动生成的源码压缩包需要先构建。

安装前先在下载目录核对校验值。macOS 或装有 `shasum` 的 Linux 可运行下方命令，确认显示 `OK`。

```sh
shasum -a 256 -c dsh-swarmbeat-0.3.6.tgz.sha256
ARCHIVE="$PWD/dsh-swarmbeat-0.3.6.tgz"
```

Windows 用户请在 PowerShell 中执行以下命令。确认没有报错后再安装。

```powershell
$ARCHIVE = (Resolve-Path .\dsh-swarmbeat-0.3.6.tgz).Path
$expected = (Get-Content "$ARCHIVE.sha256" -Raw).Split(' ')[0]
if ((Get-FileHash $ARCHIVE -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
```

请将压缩包保留在宿主可读取的位置（在 Web 页面安装时请填写 Web 服务器上的路径）。在「插件 → 添加插件 → 安装第三方插件」的「包名或地址」中粘贴绝对路径，或将 `"$ARCHIVE"` 传给对应的 CLI（`desktop` 需先完全退出应用并使用应用自带 CLI）。

```sh
dsh plugin --profile web add "$ARCHIVE"
```

```sh
dsh plugin --profile desktop add "$ARCHIVE"
```

</details>

<details>
<summary>从源码自行构建</summary>

在仓库根目录使用 Node 24.24.0 和 pnpm 12.29.0 执行以下命令。自行构建的包可能与发行附件的校验值不同。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
pack_dir="$(mktemp -d)"
pnpm pack --ignore-scripts --pack-destination "$pack_dir"
ARCHIVE="$pack_dir/dsh-swarmbeat-0.3.6.tgz"
printf '%s\n' "$ARCHIVE"
```

</details>

## 试一次只读复核

在「插件」里确认 SwarmBeat 已启用，先用 DSH 配置的模型正常对话。打开包含 README 的项目，在根会话里发送一次以下请求。

```text
/swarmit 请两名工作者分别只读核对 README 的命令和配置默认值，由验证者复核，最后汇总差异。
```

1. 根会话成为协调者。首名工作者启动后，输入框上方出现实时状态栏。协调者结束一次回复时，工作者可能还在执行。
2. 点击「打开 Swarm 看板」或消息里的 `/swarmit` 徽标。在「概览」查看里程碑，在「消息板」读带序号的任务简报，在「舞台」实时预览产物，在「关系图」回退一步并点击「跳转至」定位原消息，在「成员」打开各工作者会话。
3. 协调者发布 `[done]` 后，状态栏收起，你可以正常追问。即使重启后，也能回到原会话点击徽标查看协作记录。在同一会话用 `/swarmit` 提交新目标，消息板会追加 `[reopened]` 并沿用原序号。

<details>
<summary><strong>协调者如何分派任务和唤醒成员</strong></summary>

![协调者分派、共享消息板唤醒与工作者生命周期](docs/images/coordinator-delegation.zh.svg)

- `variant` 为 `base` 或 `coordination` 时每轮至少拉起一名任务工作者（观察者不计入）；`sizing` 允许轻量任务直接以 `[done]`、零工作者结束。
- 新的 `post_message` 调用必须传入 `to`。例如 `{ to: ["@coordinator"], text: "已检查 @dev 和 @dev-2" }` 只发给协调者。正文、引文和简报里的名字均不增加收件人。省略 `to` 或指定未知目标会在写入前报错。用同一 `request_id` 重试时请保持收件人不变。
- `to: []` 发布看板动态，可唤醒订阅全部可见动态的成员（`mentions_only: false`）。Monitor 始终等待发给它的消息或宿主 Tick。协调者用 `{ to: [], text: "[done] 已核验" }` 结束本轮。工作者汇报完成时应明确填写收件人。
- `to: ["@dev"]` 只指定 dev，`to: ["group:dev"]` 指定 dev-1、dev-2 等编号成员。`@all` 面向全体，启用 `channels` 时还可用 `@#review` 指定订阅者（`@#main` 会被拒绝）。广播范围在发帖时确定，后加入者不会补收，广播也不会恢复 `stopped` 成员。
- 协调者可直接点名恢复已停止成员。有效的单人监控告警、本轮直接上下级之间或未结任务的负责人和审阅者之间的单人请求也可能触发恢复。手动暂停仍有效。宿主重启延续当前轮次，显式重开则进入新一轮。
- 回复用户前调用 `swarm_wait` 会推迟到回合结束再停泊。成员需先读完发给自己的消息，截断的内容可用 `read_board` 按序号取回。

</details>

## 插件配置

在根会话输入精确的 `/swarmit settings`（命令提示 `[goal | settings]`，不带后缀词），即可在不重启插件的情况下修改配置。

| 配置项                 | 生效层级   | 取值与默认值                                            | 说明                                                                                                                                                                  |
| ---------------------- | ---------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`              | 即时生效   | `boolean`（默认 `true`）                                | 立即允许或拦截新的 `/swarmit` 激活；已运行中的协作会继续推进直到完成或停止。                                                                                          |
| `maxLiveWorkers`       | 即时生效   | `1`–`32`（默认 `8`）                                    | 在每次 `swarm add` 前置检查时生效的并行非协调者成员上限；调低上限不会终止已启动的成员，只会阻塞新增直到槽位释放。                                                     |
| `defaultWorkspaceMode` | 即时生效   | `"inherit" \| "share" \| "branch"`（默认 `"inherit"`）  | 用于后续未显式指定 `workspace` 的新建任务工作者，不迁移已有工作区（`monitor` 与 `narrator` 仍固定保持 `inherit`）。                                                   |
| `dataDir`              | 激活时锁定 | `string`（默认 `".swarm-data"`）                        | 存储目录（保持默认且设置 `DSH_HOME` 时为 `$DSH_HOME/agy-swarm/<rootSessionId>/`）。仅对新激活协作生效，不会迁移磁盘上的已有消息板，并决定未缓存历史消息板的检索目录。 |
| `channels`             | 激活时锁定 | `boolean`（默认 `true`）                                | 为新激活协作开启多频道参数、`swarm{action:"channel"}` 及频道提示词；设为 `false` 时回归单消息板。                                                                     |
| `variant`              | 激活时锁定 | `"base" \| "coordination" \| "sizing"`（默认 `"base"`） | 为新激活协作选择协作策略档位（`base` 强制分派，`coordination` 强化验证者与构建隔离，`sizing` 允许小任务零工作者 `[done]`）。                                          |

<details>
<summary><strong><code>/swarmit settings</code> 的保存与生效方式</strong></summary>

![对话内配置命令路由、持久化与两级生效流程](docs/images/settings-flow.zh.svg)

- **协调者**沿用 DSH 原生模型与推理强度选择器。**执行者模型**与**执行者推理强度**为按根会话隔离的独立偏好，通过**保存执行者**（`GET`/`POST /api/agy-swarm/executor`）经由统一异步 I/O 锁服务 `HostIoService` 持久化到 `$DSH_HOME/swarmbeat/swarmbeat.sqlite`（WAL 模式）；可选列表始终由 DSH 通过只读 `GET /api/agy-swarm/models` 实时提供，不建板也不缓存目录。
- 保存执行者选择仅影响该根会话后续新增批次，并在同一 `DSH_HOME` 下为未来新建根会话提供初值，不改动已有成员、其他既有根会话或 DSH 原生默认值；显式保存「跟随所属 Root」会同时将当前根会话与未来新建根会话初值重置为跟随。
- 点击**保存**会通过 `SettingsForms`（`autoGenerate: true`）与 `ctx.configForms` 将六项通用配置原子写入 `cordis.patch.yml`；先点**重置**再点**保存**仅重置这六项通用配置，不修改执行者偏好；命令行 `--patch` 覆盖或并发修改会内联拒绝。
- 已发布的 DSH `0.3.0-rc.5`「插件」页面尚未渲染 `autoGenerate` 模式表单，请通过 `/swarmit settings` 或直接编辑 `cordis.patch.yml` 修改或重置六项通用配置。

</details>

## 权限、费用和历史记录

工作者会额外调用 DSH 已配置的模型，可能增加费用。成员能看到任务简报和消息板内容，这些信息可能随请求发给模型。请勿写入密钥。「只读」是给模型的指令，开始前请在 DSH 中限制工具和文件权限。

协调者使用 DSH 原生选择器。`swarm{action:"add"}` 新建成员遵循所属根会话在 `/swarmit settings` 中保存的执行者模型与推理强度（设为「跟随所属 Root」时包括工作者助手在内均跟随所属根会话），并拒绝传入 `provider`/`model`（`invalid_request`）。后续有权限的 `swarm{action:"model"}` 切模与配额恢复仍需分别传入 `swarm{action:"models"}` 返回的 `provider` 与完整 `id`（保留斜杠），保持人工暂停、状态与归属检查。

新建工作者时，`workspace` 默认采用 `defaultWorkspaceMode`。如果 `fork` 的源成员有私有工作区，省略 `workspace` 和 `paths` 会逐一克隆这些工作区当前的文件、未交接的修改和 Git 暂存状态。会话历史无法还原过去的文件。若需使用原项目目录，请显式传 `workspace: "inherit"`。

| 模式      | 实际行为                                                                                                                                                                   |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inherit` | 在 DSH 现有授权范围内使用原项目目录。请避免同时修改同一文件。                                                                                                              |
| `share`   | 每名工作者获得独立副本。即便这是默认模式，新建副本也必须指定非空的相对路径列表，如 `paths: ["src", "package.json"]`。仅在确需复制全部符合条件的内容时使用 `paths: ["."]`。 |
| `branch`  | 以 `HEAD` 创建分离的 Git 工作树，新建时不含未提交修改。缺少仓库或提交，或无法创建工作树时，操作会失败并说明原因。                                                          |

`paths` 只用于新建 `share` 副本，同一批次的成员共用这份清单。副本会递归排除版本管理目录、依赖、插件数据和默认识别的敏感文件。请查看排除说明，确认输入齐全。必需输入缺失或路径不安全会导致创建失败。副本和工作树占用磁盘，仍需设置 DSH 访问权限。

使用 `retire` 前，请核对并合入修改，包括删除和权限变更。`kill` 会立即终止参与。只有确认执行已停止、目录归属明确、交接完成且没有活动引用后，才会清理私有目录。请按返回的位置和原因检查保留的文件。

消息板首次以可写方式挂载时升级到格式 3。只读浏览和单独升级 DSH 不会转换格式。请勿用旧版插件写入升级后的消息板。

使用默认数据目录且设置了 `DSH_HOME` 时，消息板、成员和运行状态保存在 `$DSH_HOME/agy-swarm/<rootSessionId>/`。未设置时，默认位置为宿主工作目录下的 `.swarm-data/<rootSessionId>/`。DSH 还会保存会话历史。退出、禁用或卸载插件后，这些数据仍会保留。

## 排障与卸载

- 找不到命令：核对版本、配置档案和插件状态，确认在根会话中，重启后再查看斜杠菜单。`/beat` 别名已从注册、执行、斜杠菜单与重开路径退役（请将脚本切换为 `/swarmit`；未注册的 `/beat` 文本会作为普通聊天发送）。已验证归属原根会话与消息板的历史 `/beat` 命令旁会显示非独占的**命令胶囊**，历史 `/agy-swarm` 展示路径保持保留；点击历史胶囊仅只读打开消息板，不会触发重开。
- 看不到面板：确认首名工作者已经启动且本轮协作尚未完成。查看历史时点击命令徽标；同步失败可点击「重试」或重新加载客户端。
- 安装失败：确认宿主能访问 npm 仓库（或读取本地压缩包）。新版本发布后 24 小时内请显式指定 `dsh-swarmbeat@0.3.6`。若桌面端提示尚未初始化，先打开一次应用再完全退出，并检查 CLI 来源。详见[安装来源与构建要求](docs/agents/install-sources.md)。

临时停用可在「插件」里关闭 SwarmBeat。要移除插件，在目标配置档案中选择「卸载」。也可以先停止 Web 或完全退出 Desktop，只运行对应的一条 CLI 命令。重启后确认可以正常对话，且命令已消失。

```sh
dsh plugin --profile web remove dsh-swarmbeat
```

```sh
dsh plugin --profile desktop remove dsh-swarmbeat
```

<details>
<summary><strong>清理已保存的配置和历史消息板</strong></summary>

停用或卸载时，命令、HTTP 路由、状态投影、事件监听、配置订阅与界面插槽等运行时注册会自动卸载。如需一并清理已保存的配置：

1. 卸载前清理（推荐）：运行 `/swarmit settings`，先点**重置**再点**保存**，DSH 会从配置档案补丁（`$DSH_HOME/profiles/<name>/cordis.patch.yml`；若全局补丁已覆盖，则为 `$DSH_HOME/cordis.patch.yml`）移除 `id: swarmbeat` 覆盖行。
2. 离线卸载后手动清理：若未先重置就直接离线或通过 CLI 卸载，DSH 重启时只会对残留覆盖行记录一条跳过警告并正常启动（重新安装或升级时会沿用该配置）。若不想保留残留项，可手动从 `$DSH_HOME/profiles/<name>/cordis.patch.yml`（如有覆盖，同时清理 `$DSH_HOME/cordis.patch.yml`）删除 `id: swarmbeat`。
3. 历史数据需单独删除：重置配置和卸载都不会删除历史消息板目录或 DSH 会话日志。确定不再保留时，再单独删除 `$DSH_HOME/agy-swarm/`（未设置 `DSH_HOME` 时为宿主工作目录下的 `.swarm-data/`）。

</details>

## 致谢与开发

SwarmBeat 是借鉴 Antigravity 协作方式的独立插件，运行于 DeepSeek Harness，无需安装或登录 Antigravity CLI。感谢 DSH 贡献者提供智能体运行时和客户端扩展接口。

[贡献指南与本地联调](CONTRIBUTING.md) · [反馈问题](https://github.com/Rheasilvia/dsh-swarmbeat/issues) · [MIT 许可证](LICENSE)
