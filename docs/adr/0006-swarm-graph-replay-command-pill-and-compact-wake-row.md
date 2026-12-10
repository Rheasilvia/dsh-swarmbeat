# Graph Replay 时间轴拓扑、`/agy-swarm` 命令药丸与紧凑唤醒通知行

- **Status**: accepted
- **Amends**: [ADR-0005](file:///Users/chenmengjie/Documents/Workspace/rea-agy/dsh-agy-swarm/docs/adr/0005-swarm-ux-cards-theme-and-completion-lifecycle.md) Decision 1

## Context

在 DSH Web 实机验证 ADR-0005 后，仍存在三项影响观感与协作感知的客户端体验短板：

1. DSH 内置 `TurnTriggerNodeView` 仅针对固定内置来源映射标题，自定义来源 `agy-swarm/board-wake` 会退化为整行大灰框与泛化标题 `Execution requested`，折叠状态下无法一眼看到 `#seq @worker` 摘要，在多轮协作时显得厚重突兀。
2. 用户输入消息中的 `/agy-swarm` 仍以纯文本气泡展示，未利用 DSH `UserText` 行内渲染通道形成视觉锚点与看板直达入口。
3. 右侧面板的 **Graph** 标签页仅展示静态径向圆点与直线边，缺少截图所示的时间轴回放、`@all` 广播虚线展开、无提及发帖虚线胶囊辨识与消息跳转联动。

## Decisions

1. **优先接管 `turn-trigger` 并严格限定 Swarm 紧凑态范围**：
   - 修订 ADR-0005 第 1 条决策：在插件中以较高优先级（`priority: -10`，数值越小优先级越高，覆盖 `ui-chat` 默认的 `0`）注册 `conversation.chat.node` 的 `key: 'turn-trigger'`。
   - 仅当 `source.kind === 'agy-swarm/board-wake'` 时渲染为极简紧凑单行事件条（Swarm 图标、`source.summary` 摘要、时钟时间、`Board` 快捷跳转按钮与可折叠正文）；其他内置来源（`goal`、`agent-message`、`team-message`、`subagent-settled`、`webhook`/`github`、`schedule`、`tool-jobs`、`cordis-host-runner`、`retry` 等）保持与 DSH 原生结构及语义一致的退化渲染，确保零修改 `deepseek-harness`。
   - _Revisit boundary_：若未来 DSH 上游为 `turn-trigger` 开放按 `source.kind` 分发的子 slot，可迁回 keyed child slot。

2. **隔离规则 ID 注册 `/agy-swarm` 命令药丸（Command Pill）**：
   - 通过 `ctx.inject(['uiConversation'], ...)` 注册独立规则 ID `'agy-swarm-command'` 及 `conversation.user.text.node`（`key: 'agy-swarm-command'`），避免与 `ui-goal` 占用的 `'command'` 键发生冲突。
   - 规则仅匹配位于用户消息开头（允许前导空白）且后接空白或结尾的独立 `/agy-swarm` token，不误伤正文讨论中提及的 `/agy-swarm` 或相似前缀词；在可交互聊天气泡内点击药丸直达右侧 Swarm Board，非交互预览保持只读。

3. **纯客户端派生的图谱回放（Graph Replay）**：
   - 在客户端新增纯函数 `deriveGraphTimeline`，直接基于已加载的 `messages` 与 `snapshot.members` 按回放游标 `cursorIndex` 增量派生节点活跃态、有向计数边、`@all` 广播边与 `postedWithoutMention` 标记，保持后端协议与只读 HTTP API 零改动。
   - 时间轴回放保留历史已 `killed` 成员以便还原早期沟通拓扑，同时继续过滤 `@narrator` / `@monitor` 辅助角色；开启 `Hide inactive` 时仅按当前游标前已发帖或有连线进行隐藏；预览条与 `Board` 标签页联动高亮 `#seq`。

4. **Edge-to-Edge 侧栏壳体与局部滚动契约**：
   - 遵循 DSH `ui-dockkit` `.paneBody` 的贴边约定：`SwarmBoardTab` `.root` 去除外边框、外圆角与写死 `max-height`，采用 `height: 100%; min-height: 0; overflow: hidden` 的贴边弹性布局；Header 与底线标签栏固定于顶部，各标签内容区通过 `flex: 1 1 auto; min-height: 0; overflow-y: auto` 独立滚动，全链路补齐 `min-width: 0`。
   - 禁止在消息板或面板内部调用 `scrollIntoView()`（会向上穿透滚动宿主 `.paneBody`，导致顶部标题与标签被裁切并引发双滚动条），改为直接计算并赋值容器局部 `feed.scrollTop`。

5. **无损 Markdown 渐隐折叠与渐进披露工具栏**：
   - 移除 `truncateBoardMessage` 字符硬截断，消息卡片始终完整解析渲染 Markdown，长消息默认通过 CSS `max-height` 与底部平滑 `mask-image` 渐隐遮罩收起，防止反引号代码或路径被腰斩。
   - 移除冗余副标题、外框套娃与 3px 粗竖条，改用极简底线 Tab 与 `0.5px` 细分割线消息流，并将行首 `[done]` / `[checkpoint]` 提炼至头部元信息行；仅当 `channels.length > 1` 时渲染频道下拉选择器。

6. **共享 `[board]` 唤醒信封结构化解析（新旧会话统一）**：
   - 新增纯函数 `parseBoardWakePayload` 剥离 `(wake mode: ...)`、`trigger: #...`、`You still get every message...` 与 `Cursor: you have read up to...` 等机器指令，提取结构化消息条目。
   - 同时服务于 `SwarmTurnTriggerView` 展开面板以及通过独立只读 `UserTextRule`（`agy-swarm-board-wake`）识别的历史 `source.kind === 'user'` 旧唤醒气泡；历史气泡内容仅允许 phrasing HTML 元素以兼容 `UserText` 的 `<span>` 容器。

## Consequences

- `dsh-agy-swarm` 无需修改 `deepseek-harness` 即可在聊天主窗中消除泛化的 `Execution requested` 灰框、提供可点击的 `/agy-swarm` 命令药丸，并在历史及进行中会话里流畅回放完整拓扑图。
- 接管 `turn-trigger` 要求我们持续关注 DSH 内置触发来源类型的新增演进并在回退渲染器中保持兼容。
