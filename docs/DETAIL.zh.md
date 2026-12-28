# SwarmBeat

在同一个 DeepSeek Harness 会话里，把一项复核工作分给多个智能体。协调者分派任务，验证者独立复核。你可以在共享消息板上追踪每次交接。

在 Web 或 Desktop 中打开含 README 的项目，进入**根会话**，发送下面的请求。

```text
/swarmit 请两名工作者分别只读核对 README 的命令和配置默认值，由验证者复核，最后汇总差异。
```

- 首名工作者启动后，点击输入框上方的「打开 Swarm 看板」。在「成员」里查看各自的会话，在「关系图」里回放提及并跳回原消息。
- `post_message` 必须传 `to`。`to: []` 只在消息板发布，`to: ["@dev"]` 只发给 dev，正文中的名字不会增加收件人。`group:dev` 指定编号组，`@all` 面向全体，启用 `channels` 后 `@#review` 面向当前订阅者。广播不会恢复 `stopped` 成员。协调者可以直接点名请求恢复，手动暂停期间只保留未读更正，协调者显式恢复后才投递。若重启后回执显示送达未确认，请先核对成员会话，再决定是否发起新请求。
- 协调者使用 DSH 根会话原生的模型与推理强度选择器。`swarm{action:"add"}` 新建的非协调者成员遵循当前根会话在 `/swarmit settings` 通过**保存执行者**保存的偏好（由 `HostIoService` 按根会话写入 `$DSH_HOME/swarmbeat/swarmbeat.sqlite`，同一 `DSH_HOME` 下新建根会话在创建时复制最近一次保存值；设为「跟随所属 Root」时包括工作者助手在内均跟随所属根会话，仅设强度且模型不支持时回退为模型默认）。`swarm{action:"add"}` 拒绝传入 `provider`/`model`；有权限的 `swarm{action:"model"}` 切模仍使用 `swarm{action:"models"}` 的 `provider` 和完整 `id`（保留斜杠），并保持人工暂停、状态与归属检查。
- 配额暂停与 `swarm{action:"model"}` 切模只更新会话状态，不向消息板写入合成消息；若协调者在用户轮次尚未回复就调用 `swarm_wait`，会先回复再于轮次结束时停泊。
- 协调者结束一次回复时，工作者可能还在执行。协调者发布 `[done]` 后，可以正常追问，也可以在同一会话再次输入 `/swarmit`，沿用原消息板继续协作。`/beat` 执行别名已在 DSH `0.3` 与 `0.4` 双线退役（请将脚本改用 `/swarmit`；未注册的 `/beat` 文本会作为普通聊天发送）。已验证归属的历史 `/beat` 行旁会保留非独占**命令胶囊**，历史 `/agy-swarm` 展示路径保持不变；点击历史胶囊仅只读打开消息板，不会重开。
- 单个 SwarmBeat 插件包声明 `engines.dsh: ^0.3.0-rc.1 || ^0.4.0-rc.1`，在运行时自动选择 `0.3` 或 `0.4` 适配器（支持 `^0.3.0-rc.1`、正整数 `N` 的 `0.4.0-rc.N` 与正式 `0.4.x`，使 `0.4.1-rc.1` 与 `0.4.0-rc.1.preview` 保持未激活；实测锚点为 `0.3.0-rc.5` 与 `0.4.0-rc.1`）。从 DSH `0.3` 原地升级至 `0.4` 时，完全退出 `0.3` 并保留已装插件包与数据目录，无需重装即可直接启动 `0.4`；并发运行不同代际需使用独立 `DSH_HOME` 与独立消息板目录，不支持存储格式降级。
- 协调者和工作者可以把 HTML/Canvas、3D 模型、Mermaid、Markdown、CSV/TSV、JSON、图片、PDF 和音视频推到悬浮画中画或看板的「舞台」页，文件改动时自动刷新；点「引用到输入框」不会覆盖草稿；根会话输入框也会给出下一条追问建议（按 `Tab` 填入）。
- 消息板支持元数据损坏保全与单写租约、按发送者作用域的 `request_id` 幂等（同键重试保留完整首次警告）与收件人投递回执、按发帖时 `addressed_members` 精确判定的方向化 `read_board` 筛选、可选宿主权威任务（同时驱动**概览**与实时**蜂巢**）、验证者只读隔离、统一顶层与 `payload` 的裁决参数（`task_id`、`thread_id`、`submission_id`、`decision`）与绑定生成 ID 的单次终局裁决（产物被替换或删除后自动失效）、三模式停滞监控（`off` / 默认 `passive` / 单一目标 `active`）、成员优雅退场（`swarm{action:"retire"}`，拦截未合并提交与 stash）、自定义叙述者反馈前缀（`@<narrator-name> user feedback:`），以及支持 `hasMore` 分页的检查点历史截点回放。
- 在**根会话**输入精确的 `/swarmit settings`（即使 `enabled` 为 `false` 也可打开）可在输入框上方打开设置浮层而不启动或重开协作；`/swarmit settings <更多内容>` 仍作普通目标处理，无界面宿主会提示编辑 `cordis.patch.yml`。修改通过 DSH 原生 `SettingsForms`（`autoGenerate: true`）/ `ctx.configForms` 管线原子保存至**配置档案**补丁（`cordis.patch.yml`，若已覆盖则为 `$DSH_HOME/cordis.patch.yml`）并在 `configForms` 消费者间保持同步；已发布的 DSH `0.3.0-rc.5`「插件」页面尚未渲染 `autoGenerate` 模式表单（受限于 `@deepseek-ai/dsh-settings`），请使用 `/swarmit settings` 或直接编辑 `cordis.patch.yml`。若被命令行 `--patch` 覆盖，保存会被拒绝并提示只读冲突。
- **即时生效**项（`enabled`、`maxLiveWorkers` 范围 `1`–`32` 默认 `8` 且调低不杀活成员、`defaultWorkspaceMode` 默认 `inherit` 且 `monitor`/`narrator` 始终为 `inherit`）在下次操作时生效且不中断协作；**执行者模型**与**执行者推理强度**独立按根会话通过 `GET`/`POST /api/agy-swarm/executor` 保存，并在空白根会话下通过只读 `GET /api/agy-swarm/models` 实时获取可用目录而不建板。**激活时锁定**项（`dataDir` 默认 `.swarm-data`、`channels` 默认 `true`、`variant` 支持 `base` / `coordination` / `sizing`）在首次激活时固定（含内存中重开），修改 `dataDir` 不会迁移磁盘上的已有消息板并决定未缓存历史消息板的检索位置。默认的 `base` 与 `coordination` 要求至少分派一名任务工作者，而 `sizing` 允许小任务在零工作者时以 `[done]` 结束。
- 工作者会额外调用 DSH 模型并产生费用。`inherit` 使用原目录。新建 `share` 副本需指定相对路径，例如 `paths: ["src"]`，`paths: ["."]` 表示全部符合条件的内容。`branch` 需要能成功创建 Git 工作树。默认情况下，`fork` 会克隆源成员现有的私有工作区。传 `workspace: "inherit"` 可使用原目录。请先核对权限，仅在请求中写明「只读」无法限制访问。

安装和排障方法见 [SwarmBeat 中文指南](https://github.com/Rheasilvia/dsh-swarmbeat/blob/main/README.zh.md)。安装时请核对插件包名 `dsh-swarmbeat`。

停用或卸载时，运行时注册会自动清理。如需彻底清除已保存的配置，请在卸载前通过 `/swarmit settings` 点击**重置**并**保存**；若未重置就离线卸载，DSH 重启时只会记录一条跳过补丁警告（并在重装或升级时沿用），也可手动从 `$DSH_HOME/profiles/<name>/cordis.patch.yml`（若有覆盖则含 `$DSH_HOME/cordis.patch.yml`）中删除 `id: swarmbeat`。历史消息板与成员状态默认保留在 `$DSH_HOME/agy-swarm/`（未设置 `DSH_HOME` 时为 `.swarm-data/`），除非单独删除。请勿在任务简报中放入密钥。SwarmBeat 是借鉴 Antigravity 协作方式的独立插件，无需登录 Antigravity。
