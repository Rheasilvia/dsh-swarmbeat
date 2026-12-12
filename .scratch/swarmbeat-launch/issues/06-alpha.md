# 06: 适配 0.3.0-alpha.1

**What to build:** 在新版 Web 会话面板准确显示工作者状态，并让维护者下次能重复核对预发布版的接口变动。

**Blocked by:** [04 Web 真实协作基线](04-web.md)

**Status:** done

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [x] 在固定宿主上证明旧活动注册无法提供预期显示。对照旧版 sessionActivities.registerSource 和新版 sessionPanelActivities.register，验证新版活动项文本、标识和状态。
- [x] 工作者从运行、等待到完成的状态变化在界面上可见，统计不计协调者。服务重载、禁用和重启后活动不会重复，旧服务缺席时不会无限等待。
- [x] 使用同一个新构建包在新版和基准版运行 Web 完整样例。分别核对 DSH 允许预发布的版本判断、依赖解析以及实际运行结果，包含一个未支持版本的负例。
- [x] 交付 dsh-compatibility Skill。输入当前与目标发行标签，产出 API 差异、受影响功能、验证结果和支持建议。用本次活动接口变更验证流程。

## Comments

2026-12-12 · 根据 [dsh-compatibility](../../../.agents/skills/dsh-compatibility/SKILL.md) 在两个独立只读检出目录核对发行标签，使用同一构建 `d174093` 的 `dsh-swarmbeat@0.1.0` 压缩包，SHA-256 为 `333aa31ede15b4a2cd0d410ed48db1233b760614b5ae03248d46c12fed75d686`。Linux x64、Node 24.24.0、pnpm 12.29.0、Chrome 159.0.8154.58。CLI 在隔离的 Web 配置档案安装，脚本化模型仅通过回环 HTTP 交互。

- [原包失败记录](../evidence/06/before.json) 中的 c582b32 能在新版安装和挂起，发布 #4 后无法显示 Swarm 2。[基准版 da0d984](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/client/ui-session-panel/src/client/activities.ts) 仍提供 `sessionActivities.registerSource`。[新版 741a7ae](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/packages/client/ui-session-panel/src/client/activities.ts) 改用 `sessionPanelActivities.register`，要求文本且支持等待态。按[迁移指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/docs/upgrade-guide/v0.2.3-alpha.4/session-panel-activities-api/guide.zh.md)和实际导出选择服务，仅旧版注册同名自定义区块，避免遮住新版原生活动行。
- [新版 21 项](../evidence/06/alpha.json) 和[基准版 16 项](../evidence/06/base.json)均通过。工作者标识保持不变，文本为 @成员名。#4 时 [commands 等待](../evidence/06/panel-waiting.png)，另两人运行。#5 定向唤醒后[三人运行](../evidence/06/panel-running.png)。#8 [三人完成](../evidence/06/panel-done.png)。协调者未计入。重新启用与重启后分别验证三条完成行，重开和卸载通过。真实 Cordis 服务测试覆盖单独新服务、新旧并存、撤销、重载和停用。修复前曾同时出现两个来源，修复后只保留优先的新服务。
- [兼容性记录](../evidence/06/compatibility.json) 用两个 CLI 的 app-boot 分别检查归档清单，两版均通过且无豁免。将 0.3.0-alpha.2 作为版本参数，两者均按 engines.dsh 拒绝。该负例只测版本判断。独立使用标准 semver 核对各 CLI 依赖目录内 12 个已解析 peer，均满足声明。实际加载另由上述 Web 样例证明。
- 建议保留这两个精确 Web 版本。Desktop 和其他配置档案分别见 07、08，发布候选仍需重新跑矩阵。工程检查通过，28 个文件共 153 项测试。
