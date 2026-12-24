<p align="center">
  <img src="docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">
</p>
<p align="center"><strong>多智能体并行协作，进展一目了然。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文 · <a href="#版本新特性">版本新特性</a> · <a href="#安装">安装</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.3">v0.2.3</a></p>

https://github.com/user-attachments/assets/0bbba479-922d-4fee-983b-d16badf683a2

**Neon Synth Studio** · 22 秒 · 1080p · 中英字幕<br>
打开声音，听听五名智能体协作搭建的网页合成器。

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）里用 `/swarmit` 说出目标，SwarmBeat 就会自动分工，让多个智能体同时开工。你可以在对话里随时补充需求，在看板上回放每次交接。

> **为什么叫 `/swarmit`？** 名字来自 xQc 的 vibe coding 直播：他一边喊着 “SWARM IT!” 一边放出一堆子代理，结果大家互相踩掉了改动。SwarmBeat 给每个成员划清角色，把交接记录留在可回放的消息板上。`/beat` 已废弃。

## 版本新特性

<details open>
<summary><strong>v0.2.3：高韧性多路复用消息板流与非阻塞宿主 I/O</strong></summary>

- 宿主多路复用 SSE `GET /api/agy-swarm/events?swarmIds=...` 新增 `20s` 共享 `.unref()` `: keepalive` 心跳、反缓冲响应头（`Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`）、仅基于请求头 `Last-Event-ID` 的有界内联回放（`<= 200` 条 / `1 MiB`）、`desiredSize <= 0` 有界内存背压（不强断慢客户端），并保留 `?swarmId=` 向后兼容（[ADR-0031](docs/adr/0031-resilient-multiplexed-board-stream-and-host-nonblocking-io.md)）。
- 客户端以 `fetch` + `ReadableStream` SSE 传输替换原生 `EventSource`，支持 `60s` 字节看门狗、`15s` 单请求超时、遵循 `Retry-After` 的抖动退避（`500ms`→`15s`）、`401`/`403`/初始 `404` 终态暂停、`document.baseURI` 子路径解析，并修复 `full_load_error`/`catch_up_error`/`page_error` 状态机缺陷。
- 同源 HTTP/1.1 连接池收敛：新增跨标签页 `BroadcastChannel` 领主-跟随共享、`4s` linger 复用、**已结算协作**零 SSE 并在重开时自动升级、被动监听 DSH `ctx.connection`（离线/休眠/代际推进时立即恢复且不调用 `reconnect()`）、HTML 子资源（`24 → 3`）与投影刷新（`2`）并发限流、双波次首屏加载以及 `2s` 瞬时重连横幅缓冲窗口。
- 宿主重 I/O 非阻塞化：将 `share`/`branch` 工作区复制/Git/删除与 **舞台** 基线目录扫描改为异步非阻塞操作；在 `Board.close()` 与路由销毁时主动关闭 SSE 流，合并微任务 `onChange` 广播，并将 `BoardRoster.markReadAndSeen` 收敛为单次持久化。
- 可靠性与治理升级（方案 C，[ADR-0032](docs/adr/0032-plan-c-reliability-tasks-and-explicit-roles.md)）：严格校验元数据并保留损坏原件返回 HTTP `503`、隔离断写尾部并拦截缺失序号游标前推、规范化路径单写租约、按板与发送者作用域的 `request_id` 发帖幂等（保留完整首次警告）、按收件人投递回执（`GET /api/agy-swarm/messages/delivery`）、按发帖时目标判定的方向化 `read_board` 检索、四原生角色承载五种公开身份与验证者只读隔离及自定义叙述者反馈前缀（`@<narrator-name> user feedback:`）、宿主权威任务追踪（`GET /api/agy-swarm/tasks`，驱动**概览**与实时**蜂巢**）及统一顶层/`payload` 的绑定生成 ID 单次终局裁决、三模式停滞监控（`off` / 默认 `passive` / 单一目标 `active`）、成员优雅退场（`swarm{action:"retire"}`，拦截未合并提交与 stash），以及支持 `hasMore` 分页的检查点历史截点回放（`GET /api/agy-swarm/history`）。

</details>

<details>
<summary><strong>v0.2.2：权威实时舞台同步与协作结束隔离</strong></summary>

完整说明见[版本记录（`v0.2.2`）](docs/releases.zh.md#v022)。

</details>

<details>
<summary><strong>v0.2.1：紧凑概览画廊、三层舞台浏览器与自动发现加固（5 张）</strong></summary>

完整说明见[版本记录（`v0.2.1`）](docs/releases.zh.md#v021)。

<p align="center">
  <a href="docs/images/releases/v0.2.1/stage-showcase.webp"><img src="docs/images/releases/v0.2.1/stage-showcase.webp" width="100%" alt="紧凑概览画廊、宽屏三层舞台浏览器与兄弟缩略图条、已交付筛选与缺失提示、窄屏抽屉以及画中画搜索切换器"></a>
</p>
<p align="center"><em>依次演示：紧凑概览画廊、宽屏舞台浏览器与兄弟条、已交付筛选、窄屏抽屉以及画中画分组搜索切换器。</em></p>
<p align="center">
  <a href="docs/images/releases/v0.2.1/reel-overview-shelf.png"><img src="docs/images/releases/v0.2.1/reel-overview-shelf.png" width="48%" alt="概览页中的单行紧凑 Reel 画廊与自适应 +84 尾卡"></a>
  <a href="docs/images/releases/v0.2.1/stage-browser-wide.png"><img src="docs/images/releases/v0.2.1/stage-browser-wide.png" width="48%" alt="宽屏三层舞台浏览器：左侧目录栏、面包屑顶栏、预览画布与底部兄弟缩略图条"></a>
</p>
<p align="center">
  <a href="docs/images/releases/v0.2.1/stage-delivered-filter.png"><img src="docs/images/releases/v0.2.1/stage-delivered-filter.png" width="48%" alt="筛选至已交付视图，展示全部 6 项显式交付物以及缺失文件提示"></a>
  <a href="docs/images/releases/v0.2.1/stage-pip-switcher.png"><img src="docs/images/releases/v0.2.1/stage-pip-switcher.png" width="48%" alt="紧凑画中画窗口及展开的可搜索、可筛选、按目录分组的切换器弹窗"></a>
</p>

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

桌面端请查看应用内置的 DSH 版本，Web 端运行 `dsh --version`。SwarmBeat 声明兼容范围为 `^0.3.0-rc.1`，推荐从 `0.3.0-rc.5` 开始。

| DSH          | Web  | 已测 Desktop 应用版本 | 查看工作者的位置          |
| ------------ | ---- | --------------------- | ------------------------- |
| `0.3.0-rc.5` | 通过 | 0.3.0-rc.5            | 会话面板 → 各成员的活动项 |

<details>
<summary>测试覆盖和非 GUI 配置档案（6 组）</summary>

Linux x64 开发测试使用本机脚本化模型，覆盖协作、重启、重开和卸载。桌面端采用从源码构建的 Electron 应用。发行包在 macOS、Windows 和 Linux 上的结果见[发行说明](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.3)。桌面端测试仅覆盖开发构建，未验证官方安装程序。

`headless`、`acp`、`sdk`、`sdk-minimal`、`sdk-preset` 和仅含基础服务的自定义配置档案均在 `0.3.0-rc.5` 通过安装、核心加载和卸载检查（共 6 组非 GUI 检查）。这些检查未启动协作，文本通道可能把 `/swarmit` 直接发给模型。[查看服务矩阵](docs/profile-matrix.md)。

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

> 新版本发布后 24 小时内，pnpm 的发布时长限制可能跳过未指定版本的安装；此时请显式使用 `dsh-swarmbeat@0.2.3`。

### CLI 安装（Web 与 Desktop）

通过 Web CLI 安装时，先停止运行中的服务，确认 PATH 中有对应版本的 DSH CLI（例如 `@deepseek-ai/dsh@0.3.0-rc.5`）和 pnpm，重启时保持 `DSH_HOME` 一致。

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

将 [dsh-swarmbeat-0.2.3.tgz](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.2.3/dsh-swarmbeat-0.2.3.tgz) 和 [dsh-swarmbeat-0.2.3.tgz.sha256](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.2.3/dsh-swarmbeat-0.2.3.tgz.sha256) 下载到同一目录。`.tgz` 是可直接安装的插件包。GitHub 自动生成的源码压缩包需要先构建。

安装前先在下载目录核对校验值。macOS 或装有 `shasum` 的 Linux 可运行下方命令，确认显示 `OK`。

```sh
shasum -a 256 -c dsh-swarmbeat-0.2.3.tgz.sha256
ARCHIVE="$PWD/dsh-swarmbeat-0.2.3.tgz"
```

Windows 用户请在 PowerShell 中执行以下命令。确认没有报错后再安装。

```powershell
$ARCHIVE = (Resolve-Path .\dsh-swarmbeat-0.2.3.tgz).Path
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
ARCHIVE="$pack_dir/dsh-swarmbeat-0.2.3.tgz"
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
- 启用 `channels` 后，`@name` 与 `@all` 跨频道唤醒，`@#channel` 仅唤醒订阅者，`@#main` 会被拒绝（请改用 `@all`）。
- 尚未回复用户就调用 `swarm_wait` 会延迟至本轮结束停泊；宿主重启后存活成员挂载为 `stopped`，在消息板 `@name` 即可唤醒。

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

- 点击**保存**会通过 `SettingsForms`（`autoGenerate: true`）与 `ctx.configForms` 原子写入 `cordis.patch.yml`；先点**重置**再点**保存**可清空覆盖项；若存在命令行 `--patch` 覆盖或并发修改，保存会被拒绝并内联提示。
- 已发布的 DSH `0.3.0-rc.5`「插件」页面尚未渲染 `autoGenerate` 模式表单，请通过 `/swarmit settings` 或直接编辑 `cordis.patch.yml` 修改或重置。

</details>

## 权限、费用和历史记录

工作者会额外调用 DSH 已配置的模型，可能增加费用。成员能看到任务简报和消息板内容，这些信息可能随请求发给模型。请勿写入密钥。「只读」是给模型的指令，开始前请在 DSH 中限制工具和文件权限。

协调者创建工作者时，`workspace` 参数决定工作目录（新建时若省略则回退到 `defaultWorkspaceMode`）。当使用 `fork` 且未显式指定 `workspace` 时，如果源成员拥有 `share` 或 `branch` 隔离工作区，SwarmBeat 会默认克隆源成员的每个 `share`/`branch` 工作区并保留未提交修改；若克隆途中失败，系统会原子回滚已新建的工作区。如需直接沿用根项目目录而不克隆，请显式传入 `workspace: "inherit"`。

| 模式                        | 实际行为                                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inherit`（默认或显式指定） | 默认共用根项目目录（新建受 `defaultWorkspaceMode` 控制；`fork` 且源使用 `share`/`branch` 时默认改为克隆，传 `workspace: "inherit"` 可禁止克隆）。并发写入可能冲突。 |
| `share`                     | 为该工作者单独复制项目，跳过顶层 `.git` 和 `node_modules`。其他文件可能包含本地密钥，也会被复制。                                                                   |
| `branch`                    | 尝试从 `HEAD` 创建分离的 Git 工作树，新建时不包含未提交修改（`fork` 克隆时保留未提交修改）。没有 Git 仓库、没有提交或创建工作树失败时，回退到私有副本。             |

副本和工作树占用磁盘空间，无法提供安全隔离。终止工作者时可能移除其私有目录，请先复核并合入需要保留的修改。

使用默认数据目录且设置了 `DSH_HOME` 时，消息板、成员和运行状态保存在 `$DSH_HOME/agy-swarm/<rootSessionId>/`。未设置时，默认位置为宿主工作目录下的 `.swarm-data/<rootSessionId>/`。DSH 还会保存会话历史。退出、禁用或卸载插件后，这些数据仍会保留。

## 排障与卸载

- 找不到命令：核对版本、配置档案和插件状态，确认在根会话中，重启后再查看斜杠菜单。旧的 `/agy-swarm` 与已废弃的 `/beat` 徽标仍可打开历史记录；新任务请使用 `/swarmit`。
- 看不到面板：确认首名工作者已经启动且本轮协作尚未完成。查看历史时点击命令徽标；同步失败可点击「重试」或重新加载客户端。
- 安装失败：确认宿主能访问 npm 仓库（或读取本地压缩包）。新版本发布后 24 小时内请显式指定 `dsh-swarmbeat@0.2.3`。若桌面端提示尚未初始化，先打开一次应用再完全退出，并检查 CLI 来源。详见[安装来源与构建要求](docs/agents/install-sources.md)。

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
