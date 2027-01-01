<p align="center">
  <a href="../README.zh.md"><img src="brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat"></a>
</p>
<p align="center"><strong>版本记录与截图归档</strong></p>
<p align="center"><a href="releases.md">English</a> · 简体中文 · <a href="../README.zh.md">中文指南</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases">GitHub Releases</a></p>

按版本倒序记录 SwarmBeat 的主要改动、ADR 和界面截图。安装与用法见 [中文指南](../README.zh.md)。

## v0.3.7

[GitHub Release `v0.3.7`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.7) · [ADR-0036](adr/0036-explicit-board-delivery.md) · [ADR-0038](adr/0038-model-context-budget.md)

- **选择收件人。** 在根会话里用 `@` 提及成员，协调者会收到相关成员信息。要直接投递给一名工作者或验证者，可用 `/tell <成员> <消息>`。消息在共享看板可见，命令本身不会启动协调者的新回合。成员定向汇报时仍可唤醒协调者。
- **在两处查看原文。** 发送成功后，主聊天显示收件人、正文和帖号，侧栏打开成员对话。点击历史回执可以重新查看，不会重复发送。发送失败时会显示原因，侧栏保持原状。
- **区分待命与复核。** 成员默认等待定向消息。重启后，协调者响应看板回报时，只有当前轮次存在指派给该验证者的独立待审提交，才能唤醒已停止的验证者。宿主在发帖时重新检查。用户仍可直接要求成员上线待命。手动暂停后用 `resume` 恢复。
- **让交接信息更清楚。** 指派消息带有回复地址。工具说明区分进度更新和提交复核，并提示负责人何时重新读取任务版本。验证者访问文件路径和工作目录时增加了范围检查。

## v0.3.6

[GitHub Release `v0.3.6`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.6) · [ADR-0042](adr/0042-dsh-04-session-lifecycle-stage-code-viewer-and-multidir-boundary.md)

- **统一接管 DSH 0.3 / 0.4 工作区会话活动、停机与永久删除。** 在单一运行时适配接缝后归一化接入 `workspace/session-activity`、`workspace/session-stop`（0.3 为 `{ sessionId }`，0.4 为 `{ sessionIds }`）与 `workspace/session-deleted`（0.4）。仅在未完成集群存在运行中成员（含 `stopping`/`unconfirmed` 手动暂停态）、待派发唤醒或活跃 Monitor 时上报活动；停机时主动中止进行中的激活并在 3 秒窗口内并行释放全部子代理句柄，同时不标记看板为已完成以保留重启恢复；永久删除时清理看板文件、冷缓存与共享 SQLite 记录（`executor_root_preferences`、`turn_index`），自动回收干净或已验证交接的私有根目录，对脏或未验证交接的私有工作区保守留存并输出路径告警。
- **舞台显式 `code` 产物、DSH 0.4 `code.viewer` 桥接与 D1 浮层文件索引。** 新增统一 `code` 类型（覆盖 42 种常见源码及 `.diff`/`.patch` 扩展名，仅限 `stage_artifact` 显式发布、排除在被动监听之外、HTTP 路由强制 `text/plain; charset=utf-8` + `nosniff` 并受 512 KB 预览上限约束），并在 **Stage Browser** 增加中英文「代码 / Code」过滤分组。Board 舞台、画中画 PiP 与演练场共享 `StageDocumentRenderers.renderCode`（覆盖 `code` 产物、Markdown 源码与 JSON 原文回退），DSH 0.4 响应式委托原生 `code.viewer` 且零 CodeMirror 打包体积，DSH 0.3 或加载失败自动回退至无依赖行号/diff 着色等宽视图。普通代码保持无双层工具栏直通（`换行` 融入底部 `StageMetaBar`），单文件 Diff 提供 28px 轻条与 `revealLine` Hunk 跳转，多文件 Diff 增加不挤占代码高度的可筛选浮层文件索引并适配紧凑 PiP。
- **DSH 0.4 多目录工作区前置拒绝。** 在检测到 0.4 多目录环境挂载两个及以上根目录时，于创建工作树或副本之前即刻拒绝 `branch`/`share` 隔离请求并返回 `multi_dir_workspace_unsupported` 引导改用 `inherit` 或单目录工作区，同时保持 `inherit` 正常通行与沙箱 fail-closed 边界不变；在不放宽 ADR-0038 提示词上限的前提下于 `swarm-ops` 补充简明规则。

## v0.3.5

[GitHub Release `v0.3.5`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.5) · [#28](https://github.com/Rheasilvia/dsh-swarmbeat/issues/28)

- **过滤已有文件，保留启动期间的写入。** 舞台在开启 `fs.watch` 前记录起始时间。即使初次扫描先看到了启动期间写入的文件，舞台也能通过补扫和短暂的宽限期捕获这次写入。宽限期结束后，过期的通知会被丢弃。
- **处理未完成的扫描和元数据变化。** 如果初次扫描达到 10,000 个条目的上限，或读取目录时遇到 `ENOENT` 以外的错误，舞台会重新扫描排队的子目录，并通过时间戳识别旧文件。已记录文件的指纹包含文件标识（`ino`）、大小和修改时间（`mtimeMs`）。单独变更 `ctimeMs` 不会改变这个指纹。
- **按工作区收敛被动发现归属。** 舞台监听器在归因被动文件事件前，会校验该工作区根目录下存在对应的活跃成员，避免无关目录或空闲共享工作区的外部修改混入当前舞台。
- **区分中文概览回退模式文案。** 尚无显式舞台交付而进入自动发现回退模式时，中文界面改为展示「自动发现预览卷」与「自动发现」，与显式交付的「交付预览卷」区分开来。

## v0.3.4

[GitHub Release `v0.3.4`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.4)

- **按收件人核对投递。** 看板在发送时记录目标，回执区分唤醒尝试、宿主接收和已读。暂停或改派后，宿主会重新检查待投递消息。手动暂停的成员需要显式恢复。见 [ADR-0036](adr/0036-explicit-board-delivery.md)。
- **交接前保留私有工作。** 每份私有副本都有独立标识。新建副本时需指定输入路径，释放前需核对目标目录中的改动和删除。Stage 按来源工作区区分同名文件。见 [ADR-0037](adr/0037-private-workspace-ownership.md)。
- **核验最新交付。** 独立评审任务为执行者和核验者保留容量。负责人正式提交证据后，由指定核验者评审。改派会使原提交失效。验收通过后，协调者决定何时关板。见 [ADR-0039](adr/0039-independent-review.md)。
- **减少无效监控请求。** 被动模式只在内存中记录诊断。主动模式对未变化的阻塞事件最多调度一次独立 Monitor。宿主在投递告警前重新检查任务，取消过期唤醒。见 [ADR-0040](adr/0040-monitor-decisions.md)。
- **两代 DSH 共用一个安装包。** 0.3 和 0.4 适配器分别使用各自的 SDK 做类型检查，共享投递、评审与工作区规则。宿主支持范围保持不变。见 [ADR-0041](adr/0041-dsh-adapter-contracts.md)。

## v0.3.3

[GitHub Release `v0.3.3`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.3)

- **一个安装包支持 DSH 0.3 和 0.4。** 插件在启动时根据宿主版本加载适配器。0.4 适配器支持从 `0.4.0-rc.1` 起的 `0.4.0` 发布候选版和 `0.4.x` 正式版。其他 0.4 预发布版保持停用。仅支持本地执行。
- **请将脚本改用 `/swarmit`。** `/beat` 已从命令菜单移除，不能再启动或重开协作。能确认归属的历史命令仍可点击查看原看板。看板刷新与历史轮次标签不再依赖写入 DSH 内部会话记录。
- **升级前完全退出旧宿主。** 在 DSH 0.3 上安装 v0.3.3，退出后用原数据目录启动 0.4。未结束的看板保留进度和手动暂停状态，已结束的看板需主动重开。两代宿主同时运行时，请分开使用数据目录和看板目录。暂不支持降级读取新数据。
- **保留成员的项目副本或 Git 工作树。** Fork 会保留历史和权限边界。工作树缺失或断开时，请先恢复原文件及 Git 关联。若升级后旧成员额外获得原仓库写权限，请先检查授权，再继续协作。
- **按需迁移存储。** 只读查看看板不改写文件。首次可写挂载时，仅在需要转换格式时备份并迁移。SQLite 写入按数据库路径排队，Umzug 在同一事务中执行升级和登记版本，另用跨进程锁保护备份轮换。现有两个 SQLite 组件仍为 v1。
- **修复看板反馈和收尾行为。** 展开的投递回执会在重试后刷新。收尾时不会再额外唤醒等待中的工作者。混用任务移动和状态更新的请求会被整体拒绝，避免只写入部分变更。
- **修复舞台首次写入漏报。** 舞台在启动扫描期间收到的新文件写入事件也能触发预览，原有且未改动的文件不会自动展示。

## v0.3.2

[GitHub Release `v0.3.2`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.2)

- 在 `/swarmit settings` 中新增按根会话隔离的**执行者模型**与**执行者推理强度**偏好（`GET`/`POST /api/agy-swarm/executor`），经由统一异步 I/O 锁服务 `HostIoService` 持久化至 `$DSH_HOME/swarmbeat/swarmbeat.sqlite`（WAL 模式），同时通过只读 `GET /api/agy-swarm/models` 实时读取 DSH 模型目录。`swarm{action:"add"}` 新建成员默认遵循该根会话偏好（或在「跟随所属 Root」下跟随根会话），并拒绝直接传入 `provider`/`model`。
- 将议题与任务操作拆分为按角色裁剪的 `swarm_thread` 与 `swarm_task` 独立工具，采用逐工具 JSON Schema 承载用法与参数提示，引入按角色作用域注册的按需 DSH `ctx.skills` 手册（兼容未启用 `skills` 服务的宿主），大幅精简静态角色提示词与每轮常驻上下文体积，同时保留核心分派与安全红线常驻。
- 加固宿主执行与实测协议边界：新增有界任务读取、唤醒交接与舞台文件身份校验；修复空闲用户轮次协调者误调用 `swarm_wait`（拦截 `no_active_workers`）、工作者未 `@coordinator` 发 `[done]` 绕过拦截、`set_goal` 缺省标题回退、单活跃议题创建任务自动绑定 `thread_id`、`narrator` 读取截断长帖后清零 `omitted` 回执、`narrator`/`monitor` 禁用 `cua_run_code`，以及更准确的角色任务权限与 `verdict`/`add` 参数提示。
- 推进客户端 WCAG 2.2 Level AA 无障碍合规、单一来源 CSS Token 与布局原语治理，完成宿主持久层分层与服务端口依赖倒置并用 `dependency-cruiser` 及静态守卫锁死边界，归档停用独立的 Harbor 评测套件。

## v0.3.1

[GitHub Release `v0.3.1`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.1) · [#21](https://github.com/Rheasilvia/dsh-swarmbeat/issues/21)

- 修复模型 ID 含斜杠时工作者启动失败或请求发往错误提供方的问题。调用者使用 `magpie-gateway` 的 `group/cli-pool` 时，可省略 `model` 或传入完整 ID。新工作者会继承调用者的提供方和显式设置的推理强度，使用 `fork` 时也一样。
- `swarm{action:"models"}` 现在会列出每个模型的提供方。遇到同名模型时，分别指定 `provider` 和 `model` 即可。SwarmBeat 在发布任务前校验模型选择，切换模型时也会先确认生效，再更新看板。

## v0.3.0

[GitHub Release `v0.3.0`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.0) · [ADR-0032](adr/0032-plan-c-reliability-tasks-and-explicit-roles.md)

- 新增宿主权威任务与议题（`GET /api/agy-swarm/tasks`），统一驱动**概览**与实时**蜂巢**，支持统一顶层/`payload` 的裁决参数（`task_id`、`thread_id`、`submission_id`、`decision`）、绑定生成 ID 的单次终局裁决（关联舞台产物被替换或移除时自动失效）以及严格证据校验。
- 重构全部五个标签页的方案 C 交互体验：**概览**新增议题手风琴（进行中展开、100% 完成自动折叠）、分段进度条、「看讨论 (N)」跳转消息板聚焦、默认折叠的「叙述者解读」以及紧凑页眉「停滞提示」胶囊；**消息板**新增内联议题胶囊、带「退出聚焦」的议题聚焦条、同行方向切换（`发出的 / 收到的 / 往来`）以及逐收件人「回执」抽屉（`GET /api/agy-swarm/messages/delivery`）；**关系图**新增按议题分组的「提及」扇区（含审阅员角标与弱化已退场节点）、「蜂巢」议题六边形与「按议题筛选」、融合历史回看（`#N/M` 与「返回实时」，`GET /api/agy-swarm/history`）的单行传输栏；**成员**按「活跃 / 已退场 / 已终止」分组并展示五种角色标签与隔离未验证警示；**舞台**新增 `generationId` 版本提示与琥珀色「预览不可用」角标。
- 加固消息板可靠性与生命周期：严格校验元数据并保留损坏原件返回 HTTP `503`、隔离断写尾部并拦截缺失序号游标前推、规范化路径单写租约、按板与发送者作用域的 `request_id` 幂等（保留完整首次警告）、按发帖时 `addressed_members` 精确判定的方向化 `read_board` 检索、四原生角色承载五种公开身份与验证者只读隔离、自定义叙述者反馈前缀（`@<narrator-name> user feedback:`），以及三模式停滞监控（`off` / 默认 `passive` / 单一目标 `active`）。
- 修复在真实 DSH Desktop `0.3.0-rc.5` 验收中发现的 `swarm{action:"retire"}` 停机确认缺陷：移除硬编码 `turn: 0` 的合成暂停对象，改为对空闲与离线成员执行无暂停状态确认，同时继续拦截运行中轮次与未完成后台任务。

[![SwarmBeat v0.3.0 DSH Desktop 深色实拍演示：概览议题、消息板回执、蜂巢回放、提及扇区与成员角色](images/releases/v0.3.0/plan-c-showcase.webp)](images/releases/v0.3.0/plan-c-showcase.webp)

<p align="center">
  <a href="images/releases/v0.3.0/overview-threads.png"><img src="images/releases/v0.3.0/overview-threads.png" width="48%" alt="概览页：宿主权威目标、分段进度条、折叠的已完成议题与展开的进行中议题"></a>
  <a href="images/releases/v0.3.0/board-thread-receipts.png"><img src="images/releases/v0.3.0/board-thread-receipts.png" width="48%" alt="消息板：同行方向切换、议题聚焦条、内联议题胶囊与展开的投递回执抽屉"></a>
</p>
<p align="center">
  <a href="images/releases/v0.3.0/graph-hive-replay.png"><img src="images/releases/v0.3.0/graph-hive-replay.png" width="48%" alt="蜂巢图回看历史截点 #8/9，显示返回实时按钮与按议题筛选检查器"></a>
  <a href="images/releases/v0.3.0/graph-mentions-sectors.png"><img src="images/releases/v0.3.0/graph-mentions-sectors.png" width="48%" alt="提及关系图：按议题分组扇区、审阅员角标、弱化的已退场节点与跳转至 #9"></a>
</p>
<p align="center">
  <a href="images/releases/v0.3.0/members-roles-retired.png"><img src="images/releases/v0.3.0/members-roles-retired.png" width="72%" alt="成员页：活跃成员角色标签与弱化展示的已退场分组"></a>
</p>

## v0.2.3

[GitHub Release `v0.2.3`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.3) · [规格说明](specs/resilient-board-stream.md) · [ADR-0031](adr/0031-resilient-multiplexed-board-stream-and-host-nonblocking-io.md)

- 在宿主新增高韧性多路复用 SSE 接口 `GET /api/agy-swarm/events?swarmIds=...`（保留 `?swarmId=` 旧版兼容）：采用共享 `.unref()` `20s` `: keepalive` 心跳定时器、反缓冲响应头（`Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`）、仅通过 `Last-Event-ID` 请求头传递的向量游标有界内联回放（每协作 `<= 200` 条且 `<= 1 MiB`），以及 `desiredSize <= 0` 有界内存背压处理（丢弃心跳、合并最新快照/舞台更新，积压超限时记录 `ctx.logger.warn` 并折叠为最新快照，不强断慢客户端）。
- 以 `fetch` + `ReadableStream` SSE 传输及自定义解析器替换客户端原生 `EventSource`，支持 `60s` 字节级看门狗、基于显式定时器的 `15s` 单请求超时、遵循 `Retry-After` 的抖动指数退避（`500ms`→`15s`）、`401`/`403` 与初始 `404` 终态暂停、`document.baseURI` 子路径 URL 解析、无缺口零 GET 重连，并修复 `full_load_error + connecting -> stream_open`、`catch_up_error` 与 `page_error` 状态机恢复缺陷。
- 收敛同源 HTTP/1.1 6 连接池占用：实现单源多路复用协调器、跨标签页 `BroadcastChannel` 领主-跟随共享、生产环境 `4s` `lingerMs` 复用、**已结算协作**（`finished && counts.working === 0`）零 SSE 并在 `agySwarm` 投影报告 **Reopen** 时自动升级为实时流；将 HTML 子资源并发从 `24` 降至 `3`、成员投影刷新并发限制为 `2`、首屏加载拆为两波交错请求，并为瞬时 `reconnecting` 横幅增加 `2s` 显示缓冲窗口。
- 新增被动式 DSH `ctx.connection` 桥接（仅 `import type`，绝不调用 `reconnect()`），在离线或断开期间暂停重试，在连接代际推进时立即唤醒，并在 `visibilitychange`/`online` 且静默超过 `20s` 时触发探活。
- 将宿主 `share`/`branch` 工作区复制/Git/删除操作与 **舞台** 基线目录扫描改为异步非阻塞 I/O；在 `Board.close()` 与路由销毁时主动关闭 SSE 流，通过 `queueMicrotask` 合并同 tick 的 `onChange` 快照广播，并将 `BoardRoster.markRead` 与 `markSeen` 合并为单次原子持久化 `markReadAndSeen`。
- 升级桌面端 E2E 测试（`tests/integration/desktop/stream-capture.ts`）以直接捕获多路复用 `fetch`+`ReadableStream` SSE 帧与静默 `: keepalive` 心跳，并将 `lib/client.js` 包体积预算调整至 `500,000 B` raw / `140,500 B` gzip、npm 打包体积上限调整至 `272,000 B`。

## v0.2.2

[GitHub Release `v0.2.2`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.2) · [ADR-0029](adr/0029-authoritative-stage-version-and-live-only-artifacts.md) · [ADR-0030](adr/0030-post-finish-swarm-isolation-and-member-resume-guard.md)

- 为 **舞台** 清单、HTTP 快照与 SSE 流引入持久化的单调递增 `stageVersion`，并在客户端 `BoardSyncStore` 采用权威替换语义，避免已删除产物因并集合并残留（仅在双方均缺失 `stageVersion` 时保留旧版兼容回退）。
- 强制仅保留实时存在的 **舞台** 产物：加载与刷新时裁剪 `inherit` 及活跃 `share`/`branch` 工作区中已删除的文件，移除未合入且已释放的隔离工作区条目，停止 **概览** Reel 回填未关联帧，并扩展中英文缓存与临时目录被动过滤规则。
- 在 `agent/created` 增加外部 DSH 子代理恢复拦截：实时与重启后均永久阻止 `killed` 成员及已结束看板成员被外部唤醒（含通过 `sessionPersistence` 逐级回溯离线多层嵌套助手），同时保留 SwarmBeat 内部 `narrator` 的收尾结算窗口。
- 在 `[done]` 时对称卸载协调者 Swarm 工具、协议提示词与内置工具限制，并在 `/swarmit` 重开时完整恢复；补充内核 `board.finished` 冻结防御与结束后配额错误透传，并在只读投影中将历史脏 `finished: true` 看板成员归一化为 `stopped`（不改写磁盘记录）。

## v0.2.1

[GitHub Release `v0.2.1`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.1) · [规格说明](specs/reel-stage-ux.md) · [ADR-0028](adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md)

- 将 **概览** 无上限的文本列表重构为可折叠的单行 **Reel** 画廊（宽屏 `5` 槽、窄屏 `2` 槽）：按最新优先展示显式交付物，无显式交付物时按父目录轮询选取代表帧，懒加载 `16:10` 视觉缩略图并提供简洁兜底卡片，全部条目可容纳时自动隐藏 `+N` 尾卡。
- 将 **舞台** 升级为三层浏览器：可折叠左侧目录栏（支持「全部 / 已交付」、搜索、类型筛选、默认折叠目录、分页加载及窄屏带显式关闭按钮的浮层抽屉），顶栏展示面包屑、`index / total` 与 `‹ ›` 步进切换，底部仅在同目录有多个产物时停靠同排序的兄弟缩略图条。
- 紧凑画中画切换器升级为可搜索、可筛选、按目录分组且支持分层 `Esc` 收起的列表；全看板统一到四档无衬线字阶，并为被移除的显式交付物渲染清晰的缺失提示。
- 加固宿主被动发现：热更新 `refresh` 保留显式交付标记，过滤隐藏点目录、参考/下载/临时目录与占位/损坏文件，仅在有活跃成员时被动追加新文件，并在重新加载时自动清理已删除或遗留的噪音自动发现条目（已删除的显式交付物保留并标记为 `missing`）。
- 统一推导 **概览** 工作流、**Narrator** 对齐与 **Hive** 蜂巢视图的 `stopped` 状态及 `[reopened]` 轮次隔离，避免被取消的成员沿用上一轮 `[done]` 或误回退为 `queued`。
- 在 Playground 中新增脱敏的 88 产物 `Atelier Showcase` 场景，用于可复现地生成深色主题 `16:10` 发行素材。

[![紧凑概览画廊、宽屏三层舞台浏览器与兄弟缩略图条、已交付筛选与缺失提示、窄屏抽屉以及画中画搜索切换器](images/releases/v0.2.1/stage-showcase.webp)](images/releases/v0.2.1/stage-showcase.webp)

<p align="center">
  <a href="images/releases/v0.2.1/reel-overview-shelf.png"><img src="images/releases/v0.2.1/reel-overview-shelf.png" width="48%" alt="概览页中的单行紧凑 Reel 画廊与自适应 +84 尾卡"></a>
  <a href="images/releases/v0.2.1/stage-browser-wide.png"><img src="images/releases/v0.2.1/stage-browser-wide.png" width="48%" alt="宽屏三层舞台浏览器：左侧目录栏、面包屑顶栏、预览画布与底部兄弟缩略图条"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.1/stage-delivered-filter.png"><img src="images/releases/v0.2.1/stage-delivered-filter.png" width="48%" alt="筛选至已交付视图，展示全部 6 项显式交付物以及缺失文件提示"></a>
  <a href="images/releases/v0.2.1/stage-browser-narrow-drawer.png"><img src="images/releases/v0.2.1/stage-browser-narrow-drawer.png" width="48%" alt="窄屏舞台浏览器浮层抽屉，带固定头部和显式关闭按钮"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.1/stage-pip-switcher.png"><img src="images/releases/v0.2.1/stage-pip-switcher.png" width="72%" alt="紧凑画中画窗口及展开的可搜索、可筛选、按目录分组的切换器弹窗"></a>
</p>

## v0.2.0

[GitHub Release `v0.2.0`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.0) · [ADR-0028](adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md)

- 智能体可以把 HTML/Canvas、3D 模型（`.glb`、`.gltf`、`.obj`、`.stl`）、SVG、图片（带透明棋盘和宽高标注）、Markdown、Mermaid 图表、CSV/TSV 表格、JSON、PDF 和音视频推到悬浮画中画或看板的「舞台」页，文件改动时自动刷新，各会话互不串台。
- 每类文件都配有对应的只读查看工具：3D 模型（`three@0.170.0`）支持拖拽旋转、线框、网格、背景切换和动画播停；Mermaid（`mermaid@11.4.1`）支持滚轮缩放、拖拽平移和导出 SVG；Markdown 复用 DSH 的 `MarkdownText` 并支持切源码和复制；CSV 支持列排序与实时搜索（`papaparse`）；JSON 支持树状折叠展开；舞台标签栏带有快速切换菜单（方向键与分层 `Esc` 收起）。
- 点「引用到输入框」会在根会话输入框填入 `针对 <target>（<context>）：`；如果里面已经有草稿，就改用反引号追加引用，不覆盖你写到一半的内容，也不在协作进行中改写工作者文件。
- 协调者或叙述者会根据当前阶段在根会话输入框里给出一条追问建议，按 `Tab` 或点「填入建议」即可填入，继续输入就会收起。

[![画中画实时频谱、按 Tab 填入追问建议、最大化 3D 合成器视图，以及引用产物追加到已有草稿](images/releases/v0.2.0/stage-showcase.webp)](images/releases/v0.2.0/stage-showcase.webp)

<p align="center">
  <a href="images/releases/v0.2.0/stage-markdown-preview.png"><img src="images/releases/v0.2.0/stage-markdown-preview.png" width="48%" alt="最大化舞台里的 Markdown 预览，含表格、KaTeX 公式和 TypeScript 代码块"></a>
  <a href="images/releases/v0.2.0/stage-3d-hud.png"><img src="images/releases/v0.2.0/stage-3d-hud.png" width="48%" alt="最大化舞台里的 3D 合成器预览，带网格和右下角控制栏"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.0/stage-mermaid-interactive.png"><img src="images/releases/v0.2.0/stage-mermaid-interactive.png" width="48%" alt="深色 Mermaid 流程图，支持缩放、源码切换和导出 SVG"></a>
  <a href="images/releases/v0.2.0/stage-csv-table.png"><img src="images/releases/v0.2.0/stage-csv-table.png" width="48%" alt="按延迟排序的 DSP 指标 CSV 表格"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.0/stage-quick-switcher.png"><img src="images/releases/v0.2.0/stage-quick-switcher.png" width="72%" alt="展开的 JSON 树与舞台标签栏快速切换器弹窗"></a>
</p>

## v0.1.9

[GitHub Release `v0.1.9`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.9) · [ADR-0026](adr/0026-drop-dsh-0-2-compatibility.md) · [ADR-0027](adr/0027-host-platform-layer-and-workspace-hardening.md)

- 概览页支持折叠里程碑，去掉重复的顶部卡片，把 DSH 会话侧栏合并为单行 Swarm 汇总。
- 限制「关系图」高度，改用双环错落排布并统一 14px 播放按钮。
- 拆分 `@host/platform` 底层边界，加固 `share` 和 `branch` 工作区清理，把宿主兼容目标推进到 DSH `0.3.0-rc.4`（移除 `0.2.x` 兼容层）。

<p align="center">
  <a href="images/overview.png"><img src="images/market/overview.webp" width="72%" alt="可折叠的概览里程碑与工作流进展卡片"></a>
</p>

## v0.1.8

[GitHub Release `v0.1.8`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.8)

- 为「关系图」画布加上鼠标滚轮缩放、拖拽平移和重置视图，并放大全看板的蜜蜂头像。
- 新增 `dsh-market` 六视图市场画廊，涵盖蜂巢、关系图、消息板、概览、成员与设置。

<p align="center">
  <a href="images/hive.png"><img src="images/market/hive.webp" width="48%" alt="以协调者为中心的蜂巢视图"></a>
  <a href="images/graph.png"><img src="images/market/graph.webp" width="48%" alt="带时间轴滑块与原消息跳转的提及关系图"></a>
</p>

## v0.1.7

[GitHub Release `v0.1.7`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.7) · [ADR-0025](adr/0025-css-modules-bundle-and-ci-optimization.md)

- 为「概览」补充各成员 Token 用量和缓存命中率明细，让配置浮层高度随视口自适应，并整合 CSS Modules 压低前端产物体积。
- 补充五名智能体协作搭出网页合成器的 Neon Synth Studio 示例和截图（`board`、`session` 与合成器界面）。

<p align="center">
  <a href="images/board.png"><img src="images/market/board.webp" width="48%" alt="Neon Synth Studio 主对话与带序号的看板交接消息"></a>
  <a href="images/synth.png"><img src="images/market/synth.webp" width="48%" alt="五名智能体协作开发的 Neon Synth Studio 网页合成器"></a>
</p>

## v0.1.6

[GitHub Release `v0.1.6`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6) · [ADR-0023](adr/0023-swarmit-command-and-beat-compatibility.md) · [ADR-0024](adr/0024-in-chat-settings-and-volatile-profile-config.md)

- 主命令改为 `/swarmit`（废弃 `/beat`），新增对话内 `/swarmit settings` 浮层：原子写回 `cordis.patch.yml`、遇命令行 `--patch` 覆盖时给出只读提示，并区分即时生效与激活时锁定配置项。
- 过滤首次挂载前未激活 Swarm 的轮次事件，并加固桌面端启动时序。

<p align="center">
  <a href="images/settings.png"><img src="images/market/settings.webp" width="72%" alt="对话内 SwarmBeat 设置浮层与并发和工作区默认值"></a>
</p>

## v0.1.0 至 v0.1.5

[v0.1.0](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.0) · [v0.1.4](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.4) · [v0.1.5](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.5) · [ADR-0017](adr/0017-explicit-forks-and-transcript-boundaries.md) · [ADR-0022](adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md)

- 完成共享只读消息板、`@name` / `@all` / `@#channel` 唤醒路由、`swarm_wait` 延迟停泊、「成员」会话跳转、会话侧栏入口、带工作区原子克隆的显式 `fork`、冷恢复预设收敛以及重启后 `[reopened]` 续跑能力。

<p align="center">
  <a href="images/members.png"><img src="images/market/members.webp" width="48%" alt="成员页展示各工作者模型、工作区与已读游标"></a>
  <a href="images/session.png"><img src="images/market/session.webp" width="48%" alt="会话侧栏显示已完成的协作及全部工作者对话入口"></a>
</p>
