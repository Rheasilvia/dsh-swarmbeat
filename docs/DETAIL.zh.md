# SwarmBeat

在同一个 DeepSeek Harness 会话里，把一项复核工作分给多个智能体。协调者分派任务，验证者独立复核。你可以在共享消息板上追踪每次交接。

在 Web 或 Desktop 中打开含 README 的项目，进入**根会话**，发送下面的请求。

```text
/swarmit 请两名工作者分别只读核对 README 的命令和配置默认值，由验证者复核，最后汇总差异。
```

- 首名工作者启动后，点击输入框上方的「打开 Swarm 看板」。在「成员」里查看各自的会话，在「关系图」里回放提及并跳回原消息。
- 普通进度消息不会唤醒正在等待的工作者。用 `@name`、`@all` 或已订阅的 `@#channel`（启用 `channels` 时）提及成员后，等待中的工作者会唤醒，宿主重启后处于 `stopped` 的工作者也会随之恢复。
- 配额暂停与 `swarm{action:"model"}` 切模只更新会话状态，不向消息板写入合成消息；若协调者在用户轮次尚未回复就调用 `swarm_wait`，会先回复再于轮次结束时停泊。
- 协调者结束一次回复时，工作者可能还在执行。协调者发布 `[done]` 后，可以正常追问，也可以在同一会话再次输入 `/swarmit`（或已废弃别名 `/beat`），沿用原消息板继续协作。
- 支持配置 `variant`（`base` / `coordination` / `sizing`，默认 `base`）、`channels`（默认 `true`，设为 `false` 仅保留单消息板）、`maxLiveWorkers`（`8`）、`defaultWorkspaceMode`（`inherit`）、`dataDir`（`.swarm-data`）和 `enabled`（`true`）。默认的 `base` 与 `coordination` 要求至少分派一名任务工作者，而 `sizing` 允许小任务在零工作者时以 `[done]` 结束。
- 工作者使用 DSH 已配置的模型，会增加调用费用。新建工作者在 `defaultWorkspaceMode` 为 `inherit` 时共用项目目录，而 `fork` 会默认克隆源成员的 `share`/`branch` 工作区（失败时原子回滚），除非显式指定 `workspace: "inherit"`。开始前请核对权限，仅在请求中写明「只读」无法限制文件访问。

安装和排障方法见 [SwarmBeat 中文指南](https://github.com/Rheasilvia/dsh-swarmbeat/blob/main/README.zh.md)。安装时请核对插件包名 `dsh-swarmbeat`。

退出或卸载后，消息板和成员状态仍保留在本地。请勿在任务简报中放入密钥。SwarmBeat 是借鉴 Antigravity 协作方式的独立插件，无需登录 Antigravity。
