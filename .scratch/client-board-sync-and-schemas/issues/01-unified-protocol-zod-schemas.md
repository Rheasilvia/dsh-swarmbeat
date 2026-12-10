# 01: 统一 Protocol 运行时 Zod 校验契约并迁移 Host 与内部导入

**What to build:** 在 `protocol` 根入口统一导出 **会话投影（`agySwarm`）**、装饰消息、图谱快照、概览视图、持久化状态事件与 **只读连接桥（`connection.fetch`）** 响应/SSE 帧的运行时 Zod 校验 Schema 与线缆类型，迁移既有 4 处 `view-schema` 内部导入并移除该冗余转发入口，同时让 Host 会话投影直接复用 `protocol` Schema 并以行为测试锁定校验契约。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `protocol` 根入口导出全部运行期 Zod Schema（含 `BoardMessagesResponse`、`BoardOverviewResponse`、`SwarmSseFrame`、`SwarmStateEventRecord` 与 `SwarmOverviewView`），可选字段在 `.transform(...)` 中规范化以符合 `exactOptionalPropertyTypes: true` 且无任何 `as` 断言。
- [x] 既有 `view-schema` 内部引用全部迁至 `protocol` 根入口并删除多余转发入口，Host 投影注册复用 `protocol` Schema，移除重复本地定义。
- [x] 协议行为测试覆盖全部新增 Schema 的合法轮询接收与畸形载荷拒收，打包冒烟测试适配平台外置 `zod` 依赖，且 `verify:no-comments`、`lint:boundaries`、`typecheck` 与相关测试套件全部通过。
