# 03: 以 Protocol Zod 校验消除客户端会话投影与协作运行事件的无校验断言

**What to build:** 在客户端读取 **会话投影（`agySwarm`）**、侧栏标签视图以及 **协作运行面板（Swarm Run Panel）** 折叠 `plugin:agy-swarm/state` 会话事件记录时全面接入 `protocol` 运行时 Zod 校验与运行时类型守卫，消除无校验 `as` 断言，确保畸形或残缺载荷安全降级同时保持 React 19 选择器引用稳定性。

**Blocked by:** 01: 统一 Protocol 运行时 Zod 校验契约并迁移 Host 与内部导入

**Status:** done

- [x] 客户端 **会话投影（`agySwarm`）** 读取经由 `WeakMap` 记忆化的 Zod 校验解析，同一原始对象引用重复读取保持 `Object.is` 稳定，畸形投影返回 `null` 不抛异常。
- [x] 侧栏标签视图读取使用运行时类型守卫，消除 `as unknown as` 双重强制转换与 `projectionsBySession` 重复结构断言。
- [x] `plugin:agy-swarm/state` 事件匹配与状态折叠经由 `protocol` Schema 校验，畸形或残缺事件返回 `null` 并在更新时保留既有合法状态；对应行为测试、零注释检查、`lint` 与 `typecheck` 全部通过。
