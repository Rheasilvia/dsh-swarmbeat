# 06: 适配 0.3.0-alpha.1

**What to build:** 在新版 Web 会话面板准确显示工作者状态，并让维护者下次能重复核对预发布版的接口变动。

**Blocked by:** [04 Web 真实协作基线](04-web.md)

**Status:** ready-for-agent

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [ ] 在固定宿主上证明旧活动注册无法提供预期显示。对照旧版 sessionActivities.registerSource 和新版 sessionPanelActivities.register，验证新版活动项文本、标识和状态。
- [ ] 工作者从运行、等待到完成的状态变化在界面上可见，统计不计协调者。服务重载、禁用和重启后活动不会重复，旧服务缺席时不会无限等待。
- [ ] 使用同一个新构建包在新版和基准版运行 Web 完整样例。分别核对 DSH 允许预发布的版本判断、依赖解析以及实际运行结果，包含一个未支持版本的负例。
- [ ] 交付 dsh-compatibility Skill。输入当前与目标发行标签，产出 API 差异、受影响功能、验证结果和支持建议。用本次活动接口变更验证流程。
