# 13 · 市场检索

**Status:** draft

**Blocked by:** [12 公开分发](12-distribution.md)

[发布规格](../spec.md) · [审阅单](../review.md)

## 交付目标

让新用户能在社区市场与 DSH 原生「发现」的指定索引中检索、识别并安装正确的 SwarmBeat。每个渠道单独记录结果。

## 验收条件

- [ ] 按审阅单中的现行贡献指南复核公开仓库年龄、dsh-plugin Topic、真实可安装的 dsh.bundle 和分类。检查 npm 的 repository 地址、版本及发布时间能与社区目录关联。
- [ ] 为 Awesome DSH Plugin 目录准备单个 YAML 条目。按最终仓库大小写生成文件名，若地址为 Rheasilvia/dsh-swarmbeat，文件名对应 Rheasilvia__dsh-swarmbeat.yml。建议 workflow 分类、单行英文句号结尾、中文描述、GitHub 托管方形位图。避免手填 npm 映射或修改生成的 README。
- [ ] 核对公开仓库的 screenshots.json 和可下载素材。描述覆盖多智能体、消息板、定向唤醒与图谱回放，说明可核实的特色。通过目录校验后，仅经明确授权向目录仓库发 PR。
- [ ] 记录 PR 审核、合并、网站和 dshmarket 插件可搜的独立状态。用产品名和包名检索，检查卡片、来源、版本及实际安装目标。审核中或尚未同步时保留待办。
- [ ] 在隔离配置档案启用自定义插件索引，添加审阅单指定的社区索引，核对条目、版本兼容和安装来源并验证安装。明确索引需用户添加，必要时排查 npm 关联或索引构建延迟。
