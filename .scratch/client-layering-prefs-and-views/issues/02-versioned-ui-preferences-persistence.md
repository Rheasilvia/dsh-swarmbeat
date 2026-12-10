# 02: 实现共享版本化存储引擎、生产 `UiPreferencesStore` 与演练场偏好存储

**What to build:** 实现带 Zod 校验、`try/catch` 容错、`Object.is` 稳定缓存与跨标签页同步的 `createVersionedStorageStore` 与 `StorageAdapter`（生产 `localStorage` 与内存测试适配器），落地生产 `dsh-agy-swarm:ui-prefs:v1`（全局图谱/Follow 偏好与 LRU=16 按 `swarmId` 记忆标签与面板折叠覆盖）与演练场 `dsh-agy-swarm:playground-prefs:v1`（含 `prefers-color-scheme` 主题回退），并开放内部入口 `client/prefs.ts`。

**Blocked by:** 01

**Status:** done

- [x] 新增 `lib/state/versioned-storage.ts`、`lib/state/ui-preferences-store.ts`、`lib/playground/playground-preferences.ts` 与未发布入口 `src/packages/client/prefs.ts`。
- [x] 严格遵守 ADR-0003（绝不持久化消息板或成员表事实），通过 `.transform(...)` 规范化可选字段满足 `exactOptionalPropertyTypes: true`。
- [x] 在 `ui-preferences.test.tsx` 通过 `createMemoryStorageAdapter` 验证损坏载荷、版本迁移、配额异常、LRU=16 淘汰、跨标签事件与 `prefers-color-scheme` 回退，且 `pnpm run check` 全项通过。
