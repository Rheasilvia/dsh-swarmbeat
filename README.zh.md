<p align="center">
  <img src="https://raw.githubusercontent.com/Rheasilvia/dsh-swarmbeat/main/docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">
</p>
<p align="center"><strong>多个智能体，共用一块消息板。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文 · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.4">v0.1.4 正式版</a></p>

一名工作者核对 README 里的命令，另一名检查配置默认值，验证者独立复核两人的结论。用 **SwarmBeat**，你可以在同一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）会话里跟进三人的进度。

[![DSH Web 的 /beat 复核任务，三名工作者正在执行，消息板上已有五条消息](docs/images/board.png)](docs/images/board.png)

第 4 条消息只报告进度。第 5 条消息提及 `@commands`，唤醒了正在等待的工作者。[查看这次交接的关系图](docs/images/graph.png)。截图来自 DSH Web，演示使用脚本化模型回复。

## 选择 DSH 版本

桌面端请查看应用内置的 DSH 版本，Web 端运行 `dsh --version`。SwarmBeat 声明兼容范围为 `0.2.2-rc.5 || ^0.3.0-rc.1`；首次搭建测试环境时，建议从 `0.3.0-rc.2`（或 `0.3.0-rc.1`）开始。

| DSH          | Web   | 已测 Desktop 应用版本 | 查看工作者的位置          |
| ------------ | ----- | --------------------- | ------------------------- |
| `0.2.2-rc.5` | 通过  | 0.2.2-rc.5*           | 子代理菜单（Subagents）   |
| `0.3.0-rc.2` | 待 CI | 0.3.0-rc.2（本地）    | 会话面板 → 各成员的活动项 |

Linux x64 开发环境测试使用本机脚本化模型，覆盖协作、重启、重开和卸载。桌面端采用从源码构建的 Electron 应用，带星号的版本需要临时调整 Linux 运行时元数据。本次发行包在 macOS、Windows 和 Linux 上的结果见[发行说明](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.4)。桌面端测试仅覆盖开发构建，未验证官方安装程序。

`headless`、`acp`、`sdk`、`sdk-minimal` 和仅含基础服务的自定义配置档案在已测 RC 版本均通过安装、核心加载和卸载检查，`sdk-preset` 对应 `0.3.0-rc.2`（覆盖两个锚点宿主共 11 组非 GUI 检查）。这些检查未启动协作，文本通道可能把 `/beat` 直接发给模型。[查看服务矩阵](docs/profile-matrix.md)。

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

> 新版本发布后 24 小时内，pnpm 的发布时长限制可能跳过未指定版本的安装；此时请显式使用 `dsh-swarmbeat@0.1.4`。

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

将 [dsh-swarmbeat-0.1.4.tgz](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.1.4/dsh-swarmbeat-0.1.4.tgz) 和 [dsh-swarmbeat-0.1.4.tgz.sha256](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.1.4/dsh-swarmbeat-0.1.4.tgz.sha256) 下载到同一目录。`.tgz` 是可直接安装的插件包。GitHub 自动生成的源码压缩包需要先构建。

安装前先在下载目录核对校验值。macOS 或装有 `shasum` 的 Linux 可运行下方命令，确认显示 `OK`。

```sh
shasum -a 256 -c dsh-swarmbeat-0.1.4.tgz.sha256
ARCHIVE="$PWD/dsh-swarmbeat-0.1.4.tgz"
```

Windows 用户请在 PowerShell 中执行以下命令。确认没有报错后再安装。

```powershell
$ARCHIVE = (Resolve-Path .\dsh-swarmbeat-0.1.4.tgz).Path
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
ARCHIVE="$pack_dir/dsh-swarmbeat-0.1.4.tgz"
printf '%s\n' "$ARCHIVE"
```

</details>

## 试一次只读复核

在「插件」里确认 SwarmBeat 已启用，先用 DSH 配置的模型正常对话。打开包含 README 的项目，在**根会话**里发送一次以下请求。

```text
/beat 请两名工作者分别只读核对 README 的命令和配置默认值，由验证者复核，最后汇总差异。
```

1. 根会话成为协调者。首名工作者启动后，输入框上方出现实时状态栏。协调者结束一次回复时，工作者可能还在执行。
2. 点击「打开 Swarm 看板」或消息里的 `/beat` 徽标。在「消息板」读带序号的任务简报，在「成员」打开工作者会话，在「概览」查看里程碑。在「关系图」回退一步，点击「跳转至」定位原消息。
3. 协调者发布 `[done]` 后，状态栏收起，你可以正常追问。即使重启后，也能回到原会话点击徽标查看协作记录。在同一会话用 `/beat` 提交新目标，消息板会追加 `[reopened]` 并沿用原序号。

### 协调者如何分派任务？

每轮 `/beat` 都要把任务交给至少一名工作者，即使只是 `/beat 查一下这份 README 要求的 Node 版本`。工作者负责实现、构建、测试和修复。协调者分派任务、跟进进度、整合已完成的改动、检查集成结果并向你汇报。

对于复杂任务，协调者会将相互依赖的步骤分在一组，让独立的部分并行推进。重新开启协作时，如果原负责人的会话可以恢复，协调者可以继续把后续任务交给该工作者。

新工作者默认从任务简报开始，不继承会话历史。交接需要更多上下文时，`fork` 可以复制原工作者的会话历史，即使该工作者已被终止。复制范围截至最近一个已结束的轮次，当前轮次的变更由协调者通过简报或消息板传达。

## 权限、费用和历史记录

工作者会额外调用 DSH 已配置的模型，可能增加费用。成员能看到任务简报和消息板内容，这些信息可能随请求发给模型。请勿写入密钥。「只读」是给模型的指令，开始前请在 DSH 中限制工具和文件权限。

协调者创建工作者时，`workspace` 参数决定工作目录。

| 模式                        | 实际行为                                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `inherit`（省略时的默认值） | 共用根项目目录，并发写入可能冲突。                                                                                   |
| `share`                     | 为该工作者单独复制项目，跳过顶层 `.git` 和 `node_modules`。其他文件可能包含本地密钥，也会被复制。                    |
| `branch`                    | 尝试从 `HEAD` 创建分离的 Git 工作树，不包含未提交的修改。没有 Git 仓库、没有提交或创建工作树失败时，回退到私有副本。 |

副本和工作树占用磁盘空间，无法提供安全隔离。终止工作者时可能移除其私有目录，请先复核并合入需要保留的修改。

使用默认数据目录且设置了 `DSH_HOME` 时，消息板、成员和运行状态保存在 `$DSH_HOME/agy-swarm/<rootSessionId>/`。未设置时，默认位置为宿主工作目录下的 `.swarm-data/<rootSessionId>/`。DSH 还会保存会话历史。退出、禁用或卸载插件后，这些数据仍会保留。

## 排障与卸载

- **找不到命令**。核对版本、配置档案和插件状态，确认在根会话中，重启后再查看斜杠菜单。旧的 `/agy-swarm` 徽标仍可打开历史记录，新任务请用 `/beat`。
- **看不到面板**。确认首名工作者已经启动且本轮协作尚未完成。查看历史时点击命令徽标。同步失败可点击「重试」或重新加载客户端。
- **安装失败**。确认宿主能访问 npm 仓库（或读取本地压缩包）；新版本发布后 24 小时内请显式指定 `dsh-swarmbeat@0.1.4`。若桌面端提示尚未初始化，先打开一次应用再完全退出，并检查 CLI 来源。[安装来源与构建要求](docs/agents/install-sources.md)。

临时停用可在「插件」里关闭 SwarmBeat。要移除插件，在目标配置档案中选择「卸载」。也可以先停止 Web 或完全退出 Desktop，只运行对应的一条 CLI 命令。重启后确认可以正常对话，且命令已消失。

```sh
dsh plugin --profile web remove dsh-swarmbeat
```

```sh
dsh plugin --profile desktop remove dsh-swarmbeat
```

## 致谢与开发

SwarmBeat 是借鉴 Antigravity 协作方式的独立插件，运行于 DeepSeek Harness，无需安装或登录 Antigravity CLI。感谢 DSH 贡献者提供智能体运行时和客户端扩展接口。

[贡献指南与本地联调](CONTRIBUTING.md) · [反馈问题](https://github.com/Rheasilvia/dsh-swarmbeat/issues) · [MIT 许可证](LICENSE)
