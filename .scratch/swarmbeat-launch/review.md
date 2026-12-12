# SwarmBeat 首发审阅单

2026-12-12 · [发布规格](spec.md) · 11 份本地工单 · 2 份发布草案

01–11 已按确认的拆分登记为本地工单，状态为 `ready-for-agent`。实施前先检查直接依赖。首批可从 01、02、03 开始。12、13 仍是草案，不纳入本地实现，也不授权任何对外操作。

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
| 12 | [公开分发](drafts/12-distribution.md) | 11 | 经授权后验证 GitHub Release 与 npm 安装的产物一致 |
| 13 | [市场检索](drafts/13-discovery.md) | 12 | 经授权后提交社区目录，分别记录网站、市场插件和原生索引结果 |

## 执行与验收说明

1. **范围**。优先读规格的「三版宿主与配置档案」和「测试决策」。Web 和 Desktop 要有完整协作证据，其他入口首发只承诺验证安装与加载。
2. **拆分**。01、02、03 可独立开始。04 提供可复用的协作样例，05、06、07 分别验证两个版本差异和一个客户端差异。07 可先在基准版执行，11 再检查跨版本组合。08、09 不需要等待界面完成。
3. **维护能力**。六个 Skills 跟随真实任务交付。02 负责 swarm-protocol，03 负责 swarm-ui，04 负责 dsh-integration-test，06 负责 dsh-compatibility，10 负责 project-docs，11 负责 release。
4. **范围边界**。11 可在本地完成发布演练。12、13 的状态按实际外部结果更新。目录待审或索引未同步都不能标记为已收录。

## 登记后仍待核实的事项

- 首发只注册 /beat，旧命令仅用于识别历史消息。若现有自动化依赖旧命令，需另议兼容别名的保留期。
- 建议采用「Parallel agents. One shared board.」作为英文副标题。中文对应「多个智能体，共用一块消息板。」副标题保留为可翻译文本。
- 候选包的版本号、发布账号、最终公开仓库地址和对外发布时间在发布前核实。仓库当前声明的版本不代表已经发布。
- 若任一目标 DSH 版本无法达标，保留失败证据，单独评审缩小支持范围或继续兼容的成本。不得直接降低验收条件。

## 核验依据

调研日期为 2026-12-12。以下链接用于复核既有行为与渠道规则。目标版本的实际安装结果由后续验收补充。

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
