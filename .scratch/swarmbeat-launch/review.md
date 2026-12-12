# SwarmBeat 首发审阅单

2026-12-12 · [发布规格](spec.md) · 11 份本地工单 · 2 份发布草案

**Status:** done

01–11 已在本地完成，详见[候选验收报告](issues/11-candidate.md)。12、13 仍是草案，不授权任何对外操作。

## 任务与直接依赖

| 编号 | 任务 | 依赖 | 交付结果 |
| --- | --- | --- | --- |
| 01 | [独立包名](issues/01-bundle.md) | 无 | 干净环境能从预构建包识别并加载 dsh-swarmbeat，避免误装同名项目 |
| 02 | [激活命令与历史会话](issues/02-beat.md) | 无 | 在根会话用 /beat 启动、完成和重开协作，历史消息板仍可读 |
| 03 | [蜜蜂标志与横版字标](issues/03-identity.md) | 无 | 浅深色横版、插件小图标和市场位图都能辨认对话气泡双翼 |
| 04 | [Web 真实协作基线](issues/04-web.md) | 01、02 | 在 0.2.3-alpha.4 验证安装、协作、图谱回放、重启与卸载 |
| 05 | [适配 0.2.2-rc.5](issues/05-rc.md) | 04 | 同一套 Web 验收在旧版会话和客户端接口上通过 |
| 06 | [适配 0.3.0-alpha.1](issues/06-alpha.md) | 04 | 新版会话活动可见、可更新、可注销，基准版本不回退 |
| 07 | [Desktop 完整协作](issues/07-desktop.md) | 04 | 独立 Desktop 配置档案走通安装、协作和重启恢复 |
| 08 | [其他配置档案](issues/08-profiles.md) | 01 | 逐项验证可安装、加载、退出和移除，标明可用能力 |
| 09 | [安装来源与构建](issues/09-install-sources.md) | 01 | 验证注册表、Git、压缩包和本地目录，明确工具链要求 |
| 10 | [双语上手与展示](issues/10-docs.md) | 03、07 | 首屏大 Logo、真实示例、中英安装说明和市场截图一致 |
| 11 | [发布候选验收](issues/11-candidate.md) | 05、06、08、09、10 | 汇总同一候选包的跨版本证据、公开内容审查和发布演练 |
| 12 | [公开分发草案](drafts/12-distribution.md) | 11 | 经授权后验证 GitHub Release 与 npm 安装的产物一致 |
| 13 | [市场检索草案](drafts/13-discovery.md) | 12 | 经授权后提交社区目录，分别记录网站、市场插件和原生索引结果 |

## 执行与验收说明

- 同一份 `dsh-swarmbeat@0.1.0` 在 Linux x64 上完成 3 组 Web、3 组 Electron 开发应用协作和 16 组其他配置档案安装与加载。两个 0.2 版应用需要临时调整开发运行时元数据，未测官方安装包。使用本机脚本化模型，未接入个人账号。
- 各工单保留当时的失败与复验记录。最终支持范围以 11 的候选摘要和逐项证据为准。更换包内容须重新打包并复验。六个维护 Skills 及复现命令见[维护指南](../../AGENTS.md)。
- 已确认只注册 /beat，旧命令仅用于历史消息。两种语言的副标题分别为「Parallel agents. One shared board.」和「多个智能体，共用一块消息板。」

## 公开前仍待核实的事项

- 由维护者确认受跟踪的内部材料、历史个人路径与作者联系方式的公开范围，以及原始标志、字体与截图的来源和发布权。保留原文件及提交历史。
- 复核仓库和 npm 包归属、公开版本、下载地址与发布时间。候选版本号不代表已发布。12、13 分别记录公开下载、目录收录和指定索引的检索状态。

## 核验依据

调研日期为 2026-12-12。以下链接用于复核既有行为与渠道规则。实际安装、加载和协作结果见[工单 11](issues/11-candidate.md)。

| 核验内容 | 依据 |
| --- | --- |
| 包名冲突 | [原 npm 记录](https://registry.npmjs.org/dsh-agy-swarm) 指向 [另一个同名项目](https://github.com/higekibaka/dsh-agy-swarm)。任何安装示例都不得以该裸包名作为本项目的安装源 |
| 版本与配置档案 | [npm 宿主版本](https://registry.npmjs.org/@deepseek-ai%2fdsh) · [RC 模板](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/util/official-bundles/src/bundles.ts) · [基准版模板](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/util/official-bundles/src/bundles.ts) · [新版模板](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/packages/util/official-bundles/src/bundles.ts) |
| 版本判断和界面 | [兼容性判定](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/packages/boot/app-boot/src/plugin-compatibility.ts) · [会话存储迁移](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/upgrade-guide/v0.2.3-alpha.3/session-store-package/guide.zh.md) · [会话活动迁移](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/upgrade-guide/v0.2.3-alpha.4/session-panel-activities-api/guide.zh.md) |
| 安装 | [桌面配置档案](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/apps/desktop/src/project-manager.ts) · [CLI 的 Desktop 前提](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/apps/cli/src/plugin.ts) · [安装来源解析](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/packages/boot/plugin-manager/src/install-spec.ts) |
| 设计与开源文档 | [DSH 品牌规范](https://github.com/deepseek-ai/deepseek-harness/blob/master/BRAND_GUIDELINES.zh.md) · [插件图标指引](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset/skills/dsh-doc/references/artwork.md) · [Agent Teams 分入口安装](https://github.com/NanmiCoder/dsh-agent-teams/blob/main/README_ZH.md) · [Subagent AGY 场景与排障](https://github.com/ZEM17/dsh-subagent-agy/blob/main/README.zh.md) |
| 市场收录 | [社区市场投稿入口](https://github.com/dsh-market/dsh-market#submit-your-plugin) · [Awesome DSH Plugin 投稿规则](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md) · [npm 关联](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/scripts/probe-npm.mjs) · [索引生成逻辑](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/scripts/lib/market-index.mjs) |
| 原生发现 | [DSH 自定义插件索引](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md) · [目标社区索引](https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json) |

**版本注记**。会话活动迁移指南所在目录含 0.2.3-alpha.4，但该发行标签仍提供旧服务。对照[基准版导出](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/client/ui-session-panel/src/client/index.ts)与[新版导出](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/packages/client/ui-session-panel/src/client/index.ts)判断实际接口。

**渠道注记**。本轮主目标为 dshmarket.com 及其提供给 DSH 的社区索引。[dsh.market](https://github.com/2BingLing/dsh-market) 是独立服务，可另行评估，不作为这次的验收前提。
