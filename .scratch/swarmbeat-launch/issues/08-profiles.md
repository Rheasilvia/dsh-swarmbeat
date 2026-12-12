# 08: 其他配置档案

**What to build:** 为没有完整图形界面的用户列出安装和加载层面的真实结果。用每个版本自己的模板验证，不把安装成功解释成支持从任意输入通道调用 /beat。

**Blocked by:** [01 独立包名](01-bundle.md)

**Status:** blocked

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [ ] 逐个验证 headless、acp、sdk、sdk-minimal 和一个有明确组合清单的自定义配置档案。sdk-preset 仅在提供该模板的 0.3.0-alpha.1 纳入内置测试。
- [ ] 每种环境分别记录安装、宿主启动、核心服务加载、原有最小操作、退出和卸载。记录命令服务、子代理、会话和连接桥是否存在，区分核心加载与可选能力。
- [x] 缺少 UI 或非必要服务时不应拖垮宿主，移除后原有操作仍可用。缺少必要能力导致核心未加载时，保留失败记录和可行的修复方向。
- [x] 文档明确各配置档案的验证层次。普通文本被转交模型、只有配置行或未实际启动均不能作为激活证据。本项不增加无界面激活协议。

## Comments

2026-12-12 · [开发包逐档记录](../evidence/08/results.jsonl) · [服务矩阵与复现方法](../../../docs/profile-matrix.md)

- 基于 `1db674c` 打包 `dsh-swarmbeat-0.1.0.tgz`，SHA-256 为 `566d887ec2885a5449fa52b2a0ddb65e560421d2fa88234861854c551c71d18b`。Linux x64，Node 24.24.0，pnpm 12.29.0。每个配置档案在独立临时 HOME、DSH_HOME 和工作目录中由 DSH CLI 安装同一份本地压缩包。
- 基准版 5 组、0.3.0-alpha.1 的 6 组成功。全部观测到 appReady 及空闲核心，退出码 0。卸载后重启，核心消失，原有最小操作仍通过。两版 sdk-minimal 均缺命令、子代理和连接服务，命令入口保持 pending。只有 sdk、sdk-preset 提供连接桥注册接口。无图形界面激活不在此次验收范围。
- 0.2.2-rc.5 的 5 组均在安装阶段被 engines.dsh 拒绝，DSH 报告已回滚。日志摘录保留首条拒绝原因及回滚结果。后续各阶段未测，未作版本豁免。[05](05-rc.md) 适配后重跑全部 16 组，再核对前两项验收条件。两版 0.2 均无 sdk-preset 内置模板。
- `pnpm exec tsx tests/integration/dsh-profiles.ts "$DSH_CLI" "$ARCHIVE"` 输出逐档 JSONL。自定义档案仅用 `@deepseek-ai/dsh-base`，在未执行会话查询时曾报告操作失败，补上实际查询后通过。headless 使用本机固定模型响应，ACP 和 SDK 走真实标准输入输出握手。无真实模型凭据。工程检查 `pnpm run check` 通过 27 个测试文件、151 项测试。
