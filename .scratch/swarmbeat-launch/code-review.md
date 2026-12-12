# SwarmBeat 首发代码审查

2026-12-12 · [规格](spec.md) · [候选验收](issues/11-candidate.md)

审查范围 `main@f9ed7bc` 至 `integration/swarmbeat-launch@3388273`。两组审查分别提出 7、5 项，其中权限、重开和发布证据重复。合计 9 项均已在候选提交 `e79bed0` 处理。

## Standards

6 项违反明确约定，另有 1 项重复代码。风险最高的两项会让工作者绕过消息板，或在写入失败后把普通根会话留在受限状态。

| 发现 | 改动与复核 |
| --- | --- |
| 高 · [ADR-0005](../../docs/adr/0005-swarm-ux-cards-theme-and-completion-lifecycle.md) 要求内置通信限制在协作期间持续有效。RC 的可见工具列表漏掉被其他限制遮住的工具。 | [适配器](../../src/host/adapter/agent-composer.ts) 先限制全部名称。只在 RC 明确报告未知名称时，排除它列出的名称后重试。其他错误继续抛出。[宿主回归](../../tests/host/host.test.ts) 验证撤销外部限制后，预设提供的两种工具仍被拒绝。 |
| 高 · [ADR-0015](../../docs/adr/0015-beat-command-and-legacy-session-history.md) 的完成态在写入重开记录失败时丢失。 | [生命周期](../../src/host/swarm/orchestrator/lifecycle.ts) 先追加记录再清除完成标记。[服务](../../src/host/service.ts) 清理未注册的适配器和编排器。重启与内存两条路径注入 ENOSPC 后均保留原序号、完成态和原工具，重试只追加一次。 |
| [联调](../../.agents/skills/dsh-integration-test/SKILL.md)及[发布流程](../../.agents/skills/release/SKILL.md)要求的证据不完整也能通过。 | [发布脚本测试](../../tests/integration/release.test.ts) 覆盖错序、错误的版本与安装信息、缺少或矛盾的服务和传输记录、兼容性豁免。 |
| [仓库规则](../../AGENTS.md)要求检查输入类型，客户端假设成员目录总是数组。 | [会话列表](../../src/client/dsh/session-list.ts)与[投影读取](../../src/client/domain/projection-reader.ts)统一检查外部值。[聊天跳转测试](../../tests/client/client.test.tsx)同时覆盖无效目录和有效父会话地址。 |
| [ADR-0009](../../docs/adr/0009-client-layering-ui-preferences-and-virtualized-board.md) 规定共享成员展示语义，配额暂停被误报为等待。 | [新版面板测试](../../tests/client/activity.test.tsx)核对等待、暂停时的 `attention` 和最终完成。基准版无该状态，暂停不计为运行。 |
| 图标直接取宿主颜色，绕过[语义色规则](../../AGENTS.md)。 | [主题变量](../../src/client/components/tokens.module.css)提供图标前景色。Chrome 实测 14、16 像素在浅深两色主题中跟随文字色，腹部保留蜜金色。 |
| 重复代码 · 两个客户端独立清理错误日志。 | [共享函数](../../tests/integration/reports.ts)和[测试](../../tests/integration/reports.test.ts)核对路径、令牌、终端控制字符与四行限制。 |

## Spec

5 项，其中 2 项高风险、3 项中风险。最高风险与 Standards 相同，分别影响角色权限和完成后的普通对话。

1. 高 · [02](issues/02-beat.md) 的角色限制在其他限制撤除时失效。已覆盖 RC 继承工具与限制重叠。只检查全局工具的中间版本仍遗漏预设，保留了被拒绝的 [Web](evidence/11-rejected-882e8cf/web-rc.json) 与 [Desktop](evidence/11-rejected-882e8cf/desktop-rc.json) 记录。
2. 高 · [02](issues/02-beat.md) 的历史消息板写入失败后无法重试。已验证失败不投递目标，重试仅投递一次。
3. 中 · 同一根会话同时提交两个目标会重复重开或丢失目标。[按根会话共享激活](../../src/host/service.ts)，两个请求分别投递，只有一条重开记录和一组限制。
4. 中 · [验收判定](spec.md#证据和判定)未核对证据内容。[阻断记录](evidence/11/blocked.log)保留空目录和受损证据的退出结果。
5. 中 · [RC Desktop](evidence/11/desktop-rc/report.json) 的 Node 24.21.0 不在原声明范围。[清单](../../package.json)精确加入该版本，[打包测试](../../tests/integration/bundle.test.ts)锁定范围，演练按实际运行版本核对。

[同包验收](issues/11-candidate.md)记录完整测试、矩阵和安装来源。公开分发与检索仍按草案单独核实。
