# 07: Desktop 完整协作

**What to build:** Desktop 用户在自己的应用中安装并启用 SwarmBeat，能完成与 Web 相同的协作。先用与基准版匹配的桌面应用验证，其余版本由发布候选复验。

**Blocked by:** [04 Web 真实协作基线](04-web.md)

**Status:** done

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [x] 在隔离目录通过桌面应用初始化 desktop 配置档案。记录操作系统、应用版本与内置 DSH 版本。能够区分独立 Web 和 Desktop 已装的包。
- [x] 用应用插件页安装并启用候选包。另验 CLI 途径，先完全退出应用并确认使用正确的运行时和配置档案。未初始化时给出可操作的说明。
- [x] 通过实际 Electron 窗口运行完整协作样例。验证只读连接桥的快照和实时事件、命令药丸、会话活动、右侧消息板及图谱回放，重启后历史可读。
- [x] 在 Desktop 禁用、重启和卸载后核对无重复入口，Web 配置档案不受影响。提供脱敏截图和日志。无法启动真实应用时记录受阻，不能以浏览器截图代验。

## Comments

2026-12-12 · 在 Linux x64 的真实 Electron 开发窗口执行 [Desktop 复验步骤](../../../.agents/skills/dsh-integration-test/SKILL.md#run-desktop-on-linux-x64)。三版使用同一份 `3eb2f2a` 构建的 `dsh-swarmbeat@0.1.0`，SHA-256 为 `cb7a80b0030bda478797c5b10e09507e5d9a752ec973a8616ce6f385f1649644`。本机 HTTP 模型使用脚本化响应。运行命令为 `pnpm run test:desktop "$DSH_SOURCE" "$ARCHIVE" "$OUTPUT" 3eb2f2a`，每版使用独立 HOME、DSH_HOME、Electron 用户目录、测试工作区与回环端口。只将临时环境标记为 SSH 会话以选择宿主的内嵌目录浏览器，未建立 SSH 连接。

| Desktop | 内置 DSH | Electron / Node | 活动入口 | 结果 |
| --- | --- | --- | --- | --- |
| 0.2.2-rc.5 | 0.2.2-rc.5 | 44.7.0 / 24.21.0 | Subagents 菜单 | [21 项通过](../evidence/07/rc.json) |
| 0.2.3-alpha.4 | 0.2.3-alpha.4 | 44.11.5 / 24.22.3 | Session panel | [21 项通过](../evidence/07/base.json) |
| 0.3.0-alpha.1 | 0.3.0-alpha.1 | 44.11.5 / 24.22.3 | Session panel 成员行 | [26 项通过](../evidence/07/alpha.json) |

- 初始化前，Desktop CLI 提示先打开应用再完全退出。应用创建 `profiles/desktop` 后，从 Plugins 的第三方[安装对话框](../evidence/07/installed.png)选择本地压缩包，核对版本、来源和唯一激活项。独立 Web 配置档案的包清单保持一致。
- 普通工具可用，根会话只收到一次目标。首个工作者读完 #1 后挂起，#4 普通进度不唤醒它，#5 定向提及唤醒一次，活动计数从 2 到 3。检查[命令药丸和实时消息板](../evidence/07/board.png)、成员跳转、概览与[图谱](../evidence/07/graph.png)回放并高亮 #4。#8 后可正常追问。禁用时命令消失，重新启用后只有一个入口。
- 应用完全重启后通过药丸读取 #1–8。连接桥仅观察到只读 GET，snapshot、messages、view、events 都返回 200。实时流中 #5 和 #10 消息各一次，[重开 #9](../evidence/07/reopened.png)通过新快照同步。完全退出后使用对应的 Desktop Host CLI 和 pnpm 11.28.5 卸载，重启验证普通会话和命令消失，再退出并从 CLI 安装，重启看到唯一命令，最终退出并移除。
- 初测默认 1280 像素宽窗口两侧栏展开时，入口按钮遮住协调者状态。[修复前断言失败](../evidence/07/overlap.json)，进行中的受控任务导致测试清理强制结束了该次临时 Electron 进程。标题组允许换行后重跑三版通过。另用同一份压缩包复跑[基准 Web](../evidence/07/web.json)，16 项通过。`pnpm run check` 通过，28 个测试文件共 153 项。jsdom 的 Canvas 提示未影响断言。
- 环境限制：`dsh-v0.2.2-rc.5` 与 `dsh-v0.2.3-alpha.4` 的 `start:desktop` 拒绝 Linux。两版仅借用开发项目生成器的 mac-x64 参数建立源码包链接，再将临时 `desktop-runtime.json` 的 `platform` 改为 `linux`。0.3.0-alpha.1 的生成器直接接受 linux-x64。三版都保留沙箱和真实 Desktop Host，未改动宿主源码。结果不代表旧版官方支持 Linux，也未覆盖安装程序、打包发行版、Windows、macOS 或 Python 工具载荷。0.3.0-alpha.1 默认窗口两侧栏同时展开时，宿主左栏可能遮住[原生活动浮层](../evidence/07/alpha-panel.png)左缘。成员名和计数仍可读。发行候选另由 11 复验。
