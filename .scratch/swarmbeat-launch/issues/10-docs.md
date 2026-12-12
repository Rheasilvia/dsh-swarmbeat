# 10: 双语上手与展示

**What to build:** 英语和中文读者都能从大 Logo、真实界面和一次只读协作理解产品，在正确的配置档案开始使用，并找到维护和排障入口。

**Blocked by:** [03 蜜蜂标志与横版字标](03-identity.md)、[07 Desktop 完整协作](07-desktop.md)

**Status:** done

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [x] 英文 README 与完整中文版双向链接，首屏展示约 720 像素宽的 A2 横版大 Logo 和可翻译的简短说明。深浅主题及窄屏可读。徽章、演示和下载链接只展示有依据的状态。
- [x] 分别给出 Desktop 应用、Web、CLI、版本选择和卸载步骤，标注其他配置档案的实际能力。提供首条 /beat 只读示例、预期可见反馈、重开步骤和未出现面板时的排查路径。
- [x] 解释消息板持久化、工作区默认 inherit 与隔离条件、额外模型调用、权限和退出后的数据保留。未接入运行时的配置不得写成有效开关。
- [x] 整理贡献者指南、开发联调与致谢。同步插件内中英文标题、描述和详情，移除脚手架文案。准备市场截图清单，使用 1 至 8 张脱敏的真实截图，首张体现协作而非单独的商标。
- [x] 交付 project-docs Skill，检查双语版本表、命令、链接、截图、配置和打包后详情。记录一次从全新环境跟随指南的结果，保留未验证项供 11 核对。

## Comments

2026-12-12 · 从 `git archive 3d0cc65` 解出的干净目录，使用 Linux x64、Node 24.24.0、pnpm 12.29.0、Chrome 159.0.8154.58 和 DSH Web 0.2.3-alpha.4。按[英文](../../../README.md)和[中文](../../../README.zh.md)上手指南核对 shell 命令逐字一致，在临时 HOME、DSH_HOME 和 DSH_AGENTS_HOME 下执行冻结安装、构建、打包、核对版本、Web 添加、列出和卸载。安装复用依赖缓存。生成 `dsh-swarmbeat-0.1.0.tgz` 的 SHA-256 为 `bb0f3924e119c96c27e84e838791f5d941d1611419d8e38b62f710be41f71a38`。

- 用同一压缩包分别运行 `pnpm run test:web "$CLI" "$ARCHIVE" "$OUTPUT" 3d0cc65`，每次新建临时档案，仅模型使用本机脚本化 HTTP 回复。[中文请求](../evidence/10/zh.json)沿用原样例。[英文请求](../evidence/10/en.json)仅在临时副本中将场景的 goal 换成英文示例。两次各 16 项通过，核对单次投递、工作区缺省返回 inherit、消息板、图谱、完成、重启、重开、卸载后普通会话。上述场景使用英文客户端，未单独切换宿主界面语言。
- 另在临时副本将添加步骤替换成 [Desktop 运行器](../../../tests/integration/desktop/run.ts)中的 Plugins → Install a third-party plugin → Install → Enable now，用 Web 插件页安装同一压缩包，重启并再次跑通英文样例。[17 项通过](../evidence/10/web-ui.json)。桌面端依据 [07](07-desktop.md)，其余档案依据 [08](08-profiles.md)，安装来源依据 [09](09-install-sources.md)。最终同包矩阵交由 11 核验。
- 两份 README 经本地 Markdown 渲染、Chrome 校验，相对链接以仓库为根。1000 与 320 像素视口各测深浅模式，字标分别为 720 × 150、288 × 60，无页面横向溢出。实际 GitHub 页面尚未公开核对。[截图清单](../../../screenshots.json)按[目录规则](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)使用 07 的真实桌面消息板和关系图，逐张目检无私有任务、凭据或用户路径，PNG 仅含 IHDR、IDAT、IEND。
- [文档检查](../../../tests/integration/docs.test.ts)先发现截图清单、版本行和语言链接缺失。[打包检查](../../../scripts/dsh-dev.ts)最初报中文详情仍指向英文。修复后，用已构建的基准 DSH 执行 `pnpm run test:pack-smoke` 通过。另检查本次压缩包的两种 locale 和两页详情均与检出目录逐字节一致。工程检查 `pnpm run check` 通过 29 个文件、155 项测试，含三种工作区及 Git 工作树回退。[project-docs](../../../.agents/skills/project-docs/SKILL.md) 已通过 quick_validate。
- 待核实项包括打包桌面发行版、其他操作系统、公开下载和市场收录。未发布、未修改远端、未访问日常配置。公开渠道留至 12、13。
