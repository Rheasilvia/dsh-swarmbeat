<p align="center">
  <img src="https://raw.githubusercontent.com/Rheasilvia/dsh-swarmbeat/main/docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">
</p>
<p align="center"><strong>多个智能体，共用一块消息板。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文 · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6">v0.1.6 正式版</a></p>

**SwarmBeat** 让你在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）里直接 “SWARM IT”，靠同一块消息板分工，避免互相覆盖改动。输入 `/swarmit` 即可拉起并行工作者，用 `@mention` 按需唤醒，需要时隔离各自的工作区。

https://github.com/user-attachments/assets/d3ed75f0-35a0-447f-b0af-2b690d55c4d4

<details>
<summary>静态截图（消息板与关系图）</summary>

[![SwarmBeat 消息板](docs/images/board.png)](docs/images/board.png)

[![SwarmBeat 关系图](docs/images/graph.png)](docs/images/graph.png)

</details>

> **为什么叫 `/swarmit`？** 名字来自 xQc 的 vibe coding 直播：他一边喊着 “SWARM IT!” 一边放出一堆子代理，结果大家互相踩掉了改动。SwarmBeat 给每个成员划清角色，把交接记录留在可回放的消息板上。旧命令 `/beat` 仍作为已废弃别名保留。

## 选择 DSH 版本

桌面端请查看应用内置的 DSH 版本，Web 端运行 `dsh --version`。SwarmBeat 声明兼容范围为 `0.2.2-rc.5 || ^0.3.0-rc.1`；首次搭建测试环境时，建议从 `0.3.0-rc.2`（或 `0.3.0-rc.1`）开始。

| DSH          | Web  | 已测 Desktop 应用版本 | 查看工作者的位置          |
| ------------ | ---- | --------------------- | ------------------------- |
| `0.2.2-rc.5` | 通过 | 0.2.2-rc.5*           | 子代理菜单（Subagents）   |
| `0.3.0-rc.2` | 通过 | 0.3.0-rc.2            | 会话面板 → 各成员的活动项 |

Linux x64 开发环境测试使用本机脚本化模型，覆盖协作、重启、重开和卸载。桌面端采用从源码构建的 Electron 应用，带星号的版本需要临时调整 Linux 运行时元数据。本次发行包在 macOS、Windows 和 Linux 上的结果见[发行说明](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6)。桌面端测试仅覆盖开发构建，未验证官方安装程序。

`headless`、`acp`、`sdk`、`sdk-minimal` 和仅含基础服务的自定义配置档案在已测 RC 版本均通过安装、核心加载和卸载检查，`sdk-preset` 对应 `0.3.0-rc.2`（覆盖两个锚点宿主共 11 组非 GUI 检查）。这些检查未启动协作，文本通道可能把 `/swarmit` 直接发给模型。[查看服务矩阵](docs/profile-matrix.md)。

## 安装

### 插件市场（`dsh-market`）

在已安装 `dshmarket` 的 DSH Web 或 Desktop 中：

1. 打开「插件 → 插件市场」。
2. 搜索 `dsh-swarmbeat`，点击「安装」并启用。
3. 如有提示，重启应用。

若市场目录尚未同步，可直接通过下方的 npm 包名或 GitHub Release 压缩包安装。

### DSH 桌面端与 Web（应用内安装）

在 **DSH Desktop（桌面端）** 或 **DSH Web**（`dsh web`）中直接通过图形界面安装，无需打开终端：

1. 打开「插件 → 添加插件 → 安装第三方插件」。
2. 在「包名或地址」中输入 `dsh-swarmbeat`，点击「安装」。
3. 核对 `dsh-swarmbeat` 和版本后，选择「立即启用」。
4. 如有提示，重启应用。`desktop` 与 Web 使用独立的配置档案。

> 新版本发布后 24 小时内，pnpm 的发布时长限制可能跳过未指定版本的安装；此时请显式使用 `dsh-swarmbeat@0.1.6`。

### CLI 安装（Web 与 Desktop）

通过 **Web CLI** 安装时，先停止运行中的服务，确认 PATH 中有对应版本的 DSH CLI（例如 `@deepseek-ai/dsh@0.3.0-rc.2`）和 pnpm，重启时保持 `DSH_HOME` 一致。

```sh
dsh --version
dsh plugin --profile web add dsh-swarmbeat
dsh plugin --profile web list
dsh web
```

通过 **Desktop CLI** 安装时，先打开一次应用初始化配置档案，再**完全退出**。使用应用自带的 CLI，先核对版本。独立安装的 npm CLI 无法管理这个保留档案。安装后重新打开桌面应用。

```sh
dsh --version
dsh plugin --profile desktop list
dsh plugin --profile desktop add dsh-swarmbeat
```

<details>
<summary>通过 GitHub Release 压缩包安装（.tgz + SHA-256）</summary>

将 [dsh-swarmbeat-0.1.6.tgz](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.1.6/dsh-swarmbeat-0.1.6.tgz) 和 [dsh-swarmbeat-0.1.6.tgz.sha256](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.1.6/dsh-swarmbeat-0.1.6.tgz.sha256) 下载到同一目录。`.tgz` 是可直接安装的插件包。GitHub 自动生成的源码压缩包需要先构建。

安装前先在下载目录核对校验值。macOS 或装有 `shasum` 的 Linux 可运行下方命令，确认显示 `OK`。

```sh
shasum -a 256 -c dsh-swarmbeat-0.1.6.tgz.sha256
ARCHIVE="$PWD/dsh-swarmbeat-0.1.6.tgz"
```

Windows 用户请在 PowerShell 中执行以下命令。确认没有报错后再安装。

```powershell
$ARCHIVE = (Resolve-Path .\dsh-swarmbeat-0.1.6.tgz).Path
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
ARCHIVE="$pack_dir/dsh-swarmbeat-0.1.6.tgz"
printf '%s\n' "$ARCHIVE"
```

</details>

## 试一次只读复核

在「插件」里确认 SwarmBeat 已启用，先用 DSH 配置的模型正常对话。打开包含 README 的项目，在**根会话**里发送一次以下请求。

```text
/swarmit 请两名工作者分别只读核对 README 的命令和配置默认值，由验证者复核，最后汇总差异。
```

1. 根会话成为协调者。首名工作者启动后，输入框上方出现实时状态栏。协调者结束一次回复时，工作者可能还在执行。
2. 点击「打开 Swarm 看板」或消息里的 `/swarmit` 徽标。在「消息板」读带序号的任务简报，在「成员」打开工作者会话，在「概览」查看里程碑。在「关系图」回退一步，点击「跳转至」定位原消息。
3. 协调者发布 `[done]` 后，状态栏收起，你可以正常追问。即使重启后，也能回到原会话点击徽标查看协作记录。在同一会话用 `/swarmit` 提交新目标，消息板会追加 `[reopened]` 并沿用原序号。

### 协调者如何分派任务？

在默认的 `base`（以及 `coordination`）`variant` 下，每轮 `/swarmit` 都要求把任务交给至少一名任务工作者，即使只是 `/swarmit 查一下这份 README 要求的 Node 版本`（`monitor` 和 `narrator` 等观察者不计入任务工作者）。切换为 `variant: "sizing"` 后，对于无需拆分的轻量任务，协调者可直接完成并在零工作者的情况下发布 `[done]` 结束本轮。工作者负责实现、构建、测试和修复；命名为 `verifier` 或 `verifier-<n>` 的验证者以 `worker` 角色运行，并在界面显示验证者徽标。当前提示词不再要求常规发布 `[checkpoint]` 更新，看板仅在消息流存在 `[checkpoint]` 记录时才显示对应筛选按钮。

对于复杂任务，协调者会将相互依赖的步骤分在一组，让独立的部分并行推进。重新开启协作时，或宿主重启后重新加载未完成的协作时，仍在记录中且未被终止的成员会以 `stopped` 状态挂载；协调者在消息板上 `@name` 即可唤醒并恢复其会话，且协调者在存在历史工作者记录时即保留消息板工具权限（首轮结束即使零工作者也会解锁）。

若协调者在用户发起的轮次中尚未给出可见回复就调用 `swarm_wait`，系统会延迟停泊直到该轮结束，确保协调者先直接回复用户再进入等待，而不会静默结束。配额暂停与 `swarm{action:"model"}` 切模（支持按组基名、`all` 批量以及 `monitor`/`narrator` 自切换）只通过私密状态注入与会话面板更新，不再向共享消息板写入合成系统消息。

新工作者默认从任务简报开始，不继承会话历史。交接需要更多上下文时，`fork` 可以复制原工作者截至最近一个已结束轮次的会话历史（即使原成员处于 `stopped` 或 `killed` 状态），而原会话的子代理（`ctx.subagents`）与后台任务（`ctx.jobs`）不会被继承。当前轮次的变更由协调者通过简报或消息板传达。

在启用 `channels`（默认开启）时，大型协作可通过 `swarm{action:"channel"}` 使用 `#main`、自定义频道和 `*` 全频道订阅拆分消息流：`@name` 与 `@all` 可跨频道唤醒，`@#channel` 唤醒订阅该频道的成员，直接写 `@#main` 会被拒绝并提示改用 `@all`。消息板内置每分钟 600 条的令牌桶限流以防死循环刷屏。

## 插件配置

在**根会话**中输入精确的 `/swarmit settings`（忽略前后空白与大小写，不带多余后缀词；命令提示为 `[goal | settings]`），即可直接在输入框上方打开**设置浮层**，不会激活或重开协作组，也不会消耗协调者请求：

- **防锁定与精确匹配**：即使 `enabled` 设为 `false`，`/swarmit settings` 仍可在根会话中打开设置浮层以便重新启用；若命令后附带其他词语（例如 `/swarmit settings page is broken`），则仍按普通目标启动或重开协作。已废弃的 `/beat` 别名保留 `[goal]` 提示且未新增设置子命令，`/beat settings` 仍作为 `/beat` 目标处理。非根（子）会话会拒绝 `/swarmit settings`；仅提交该命令的浏览器会话标签页会弹出浮层（页面刷新或回放历史不会自动弹出）；无界面宿主（未提供设置界面）会返回提示，引导你在配置档案 `cordis.patch.yml` 中修改 `swarmbeat` 配置。未选择工作区的冷启动首页尚无会话输入框，且 DSH 禁止携带待发送附件提交斜杠命令。
- **配置补丁持久化与 DSH 同步**：六个易变（volatile）配置项会在点击**保存**（或先点**重置**再点**保存**将用户覆盖项清回继承基线）时，通过 DSH 原生 `SettingsForms`（`autoGenerate: true`）/ `ctx.configForms` 管线原子写入当前**配置档案**补丁（`$DSH_HOME/profiles/<name>/cordis.patch.yml`，若已在全局补丁覆盖则为 `$DSH_HOME/cordis.patch.yml`），不会重启 SwarmBeat 或中断运行中的协作组，并在各 `configForms` 消费者间保持同步。已发布的 DSH `0.2.2-rc.5` 与 `0.3.0-rc.2`「插件」页面尚未渲染 `autoGenerate` 模式表单（受限于上游 `@deepseek-ai/dsh-settings`），因此请使用 `/swarmit settings`（或直接编辑 `cordis.patch.yml`）修改或重置设置。只读会话将禁用编辑；若 DSH 通过命令行 `--patch` 覆盖了 `swarmbeat`（或另一标签页并发修改了配置），点击**保存**会被拒绝并显示内联提示，同时刷新为最新快照。

| 配置项                 | 生效层级   | 取值与默认值                                            | 说明                                                                                                                                                                    |
| ---------------------- | ---------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`              | 即时生效   | `boolean`（默认 `true`）                                | 立即允许或拦截新的 `/swarmit`（及已废弃的 `/beat`）激活；已运行中的协作组会继续推进直到完成或停止。                                                                     |
| `maxLiveWorkers`       | 即时生效   | `1`–`32`（默认 `8`）                                    | 在每次 `swarm add` 前置检查时生效的并行非协调者成员上限；调低上限不会终止已启动的成员，只会阻塞新增直到槽位释放。                                                       |
| `defaultWorkspaceMode` | 即时生效   | `"inherit" \| "share" \| "branch"`（默认 `"inherit"`）  | 用于后续未显式指定 `workspace` 的新建任务工作者（不迁移已有工作区；`monitor` 与 `narrator` 仍固定保持 `inherit`）。                                                     |
| `dataDir`              | 激活时锁定 | `string`（默认 `".swarm-data"`）                        | 存储目录（保持默认且设置 `DSH_HOME` 时为 `$DSH_HOME/agy-swarm/<rootSessionId>/`）。仅对新激活协作组生效，不会迁移磁盘上的已有消息板，并决定未缓存历史消息板的检索目录。 |
| `channels`             | 激活时锁定 | `boolean`（默认 `true`）                                | 为新激活协作组开启多频道参数、`swarm{action:"channel"}` 及频道提示词；设为 `false` 时回归单消息板。                                                                     |
| `variant`              | 激活时锁定 | `"base" \| "coordination" \| "sizing"`（默认 `"base"`） | 为新激活协作组选择协作策略档位（`base` 强制分派，`coordination` 强化验证者与构建隔离，`sizing` 允许小任务零工作者 `[done]`）。                                          |

**即时生效**项会在下次对应操作时立即采用且不打断活跃协作；**激活时锁定**项会在根会话首次激活时锁定，运行中的协作组及内存中重开的已完成协作组保持原值，修改仅对新激活的协作组生效。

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

- **找不到命令**。核对版本、配置档案和插件状态，确认在根会话中，重启后再查看斜杠菜单。旧的 `/agy-swarm` 与已废弃的 `/beat` 徽标仍可打开历史记录（`/beat` 仍作为已废弃兼容别名长期保留，暂无固定移除版本）；新任务请使用 `/swarmit`。
- **看不到面板**。确认首名工作者已经启动且本轮协作尚未完成。查看历史时点击命令徽标。同步失败可点击「重试」或重新加载客户端。
- **安装失败**。确认宿主能访问 npm 仓库（或读取本地压缩包）；新版本发布后 24 小时内请显式指定 `dsh-swarmbeat@0.1.6`。若桌面端提示尚未初始化，先打开一次应用再完全退出，并检查 CLI 来源。[安装来源与构建要求](docs/agents/install-sources.md)。

临时停用可在「插件」里关闭 SwarmBeat。要移除插件，在目标配置档案中选择「卸载」。也可以先停止 Web 或完全退出 Desktop，只运行对应的一条 CLI 命令。重启后确认可以正常对话，且命令已消失。

```sh
dsh plugin --profile web remove dsh-swarmbeat
```

```sh
dsh plugin --profile desktop remove dsh-swarmbeat
```

停用或卸载时，命令、HTTP 路由、状态投影、事件监听、配置订阅与界面插槽等运行时注册会自动卸载。若希望清理残留配置：

1. **卸载前清理配置（推荐）**：在卸载前运行 `/swarmit settings`，点击**重置**再点击**保存**，DSH 会自动从**配置档案**补丁（`$DSH_HOME/profiles/<name>/cordis.patch.yml`，若已在全局补丁覆盖则为 `$DSH_HOME/cordis.patch.yml`）中移除 `id: swarmbeat` 覆盖行。
2. **离线卸载后手动清理配置**：若未先重置就直接离线或通过 CLI 卸载，DSH 重启时只会对残留覆盖行记录一条跳过警告并正常启动（重新安装或升级时会直接沿用该配置）。如需彻底清除，可手动从 `$DSH_HOME/profiles/<name>/cordis.patch.yml`（以及如有覆盖时的 `$DSH_HOME/cordis.patch.yml`）删除 `id: swarmbeat` 条目。
3. **保留的历史消息板与会话日志（单独手动路径）**：重置配置或卸载均不会删除历史消息板目录与 DSH 会话日志。仅当你确定不再保留历史记录时，再单独删除 `$DSH_HOME/agy-swarm/`（未设置 `DSH_HOME` 时为宿主工作目录下的 `.swarm-data/`）。

## 致谢与开发

SwarmBeat 是借鉴 Antigravity 协作方式的独立插件，运行于 DeepSeek Harness，无需安装或登录 Antigravity CLI。感谢 DSH 贡献者提供智能体运行时和客户端扩展接口。

[贡献指南与本地联调](CONTRIBUTING.md) · [反馈问题](https://github.com/Rheasilvia/dsh-swarmbeat/issues) · [MIT 许可证](LICENSE)
