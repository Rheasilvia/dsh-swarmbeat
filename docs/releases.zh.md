<p align="center">
  <a href="../README.zh.md"><img src="brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat"></a>
</p>
<p align="center"><strong>版本特性与演进档案</strong></p>
<p align="center"><a href="releases.md">English</a> · 简体中文 · <a href="../README.zh.md">中文指南</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases">GitHub Releases</a></p>

本档案长期保留 SwarmBeat 各里程碑版本的功能演进说明、对应 ADR 设计文档与精裁实机画面。主 [README](../README.zh.md) 中的「版本新特性」仅保留滑动窗口（最新 1 版默认展开 + 历史里程碑折叠摘要），以便在持续发版时维持清晰简洁的入门阅读体验。

## v0.2.0

[GitHub Release `v0.2.0`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.0) · [ADR-0028](adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md)

- **实时舞台（悬浮画中画与看板「舞台」标签页）**：支持实时预览智能体产出的多模态产物（HTML/Canvas、可交互 3D `.glb`/`.gltf`/`.obj`/`.stl`、SVG、带透明棋盘与尺寸标注的图片、Markdown、Mermaid、CSV/TSV、JSON、PDF、音视频），支持文件热更新与多会话严格隔离。
- **交互式只读检视**：3D 模型提供轨道旋转、线框、网格、深浅背景、自动旋转与动画混合器 HUD（`three@0.170.0`）；Mermaid 支持滚轮缩放、拖拽平移与导出 SVG（`mermaid@11.4.1`）；Markdown 复用 DSH 原生 `MarkdownText` 并支持预览/源码/复制切换；CSV 表格支持列排序与实时检索（`papaparse`）；JSON 支持树状折叠展开；舞台标签栏提供快速切换器弹窗（方向键 + 分层 `Esc` 隔离）。
- **不覆盖草稿的结构化引用（引用到输入框）**：点击「引用到输入框」即可向根会话输入框插入 `针对 <target>（<context>）：`（若输入框已有草稿，则安全追加反引号引用），不丢失用户输入，也不在协作进行中擅自改写工作者文件。
- **阶段感知输入建议**：协调者/叙述者根据当前协作阶段推送贴合上下文的下一轮输入建议（按 `Tab` 或点击「填入建议」采纳，继续输入自动忽略）。

[![SwarmBeat v0.2.0 交互演示：画中画实时频谱、Tab 填入建议、最大化 3D 控制台 HUD 与不覆盖草稿的引用](images/releases/v0.2.0/stage-showcase.webp)](images/releases/v0.2.0/stage-showcase.webp)

<p align="center">
  <a href="images/releases/v0.2.0/stage-markdown-preview.png"><img src="images/releases/v0.2.0/stage-markdown-preview.png" width="48%" alt="最大化实时舞台中的 Markdown 渲染预览：表格、KaTeX 公式与高亮代码块"></a>
  <a href="images/releases/v0.2.0/stage-3d-hud.png"><img src="images/releases/v0.2.0/stage-3d-hud.png" width="48%" alt="最大化后的实时舞台交互式 3D 合成器预览与网格/动画 HUD"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.0/stage-mermaid-interactive.png"><img src="images/releases/v0.2.0/stage-mermaid-interactive.png" width="48%" alt="可缩放、拖拽并支持源码查看与 SVG 导出的深色 Mermaid 流程图检视器"></a>
  <a href="images/releases/v0.2.0/stage-csv-table.png"><img src="images/releases/v0.2.0/stage-csv-table.png" width="48%" alt="实时舞台内支持列排序与实时搜索筛选的 DSP 指标 CSV 表格"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.0/stage-quick-switcher.png"><img src="images/releases/v0.2.0/stage-quick-switcher.png" width="72%" alt="展开的 JSON 树与舞台标签栏快速切换器弹窗"></a>
</p>

## v0.1.9

[GitHub Release `v0.1.9`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.9) · [ADR-0026](adr/0026-drop-dsh-0-2-compatibility.md) · [ADR-0027](adr/0027-host-platform-layer-and-workspace-hardening.md)

- 推出「概览」可折叠里程碑时间线、去重后的顶部卡片，以及 DSH 会话侧栏内的单行 Swarm 汇总展示。
- 限制「关系图」高度并采用双环错落节点排版，统一 14px 播放控制图标。
- 抽离 `@host/platform` 底层叶子边界，强化 `share`/`branch` 工作区清理，并将锚点宿主推进至 DSH `0.3.0-rc.4`（移除 `0.2.x` 兼容层）。

[![可折叠的概览里程碑与工作流进展卡片](images/overview.png)](images/overview.png)

## v0.1.8

[GitHub Release `v0.1.8`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.8)

- 为「关系图」画布加入鼠标滚轮缩放、拖拽平移与视图重置控制，并放大全看板的蜜蜂角色头像。
- 新增 `dsh-market` 六视图市场画廊（覆盖蜂巢、关系图、消息板、概览、成员与设置）。

<p align="center">
  <a href="images/hive.png"><img src="images/hive.png" width="48%" alt="以协调者为中心的蜂巢工作流蜂窝图"></a>
  <a href="images/graph.png"><img src="images/graph.png" width="48%" alt="带时间轴滑块与原消息跳转的提及关系图"></a>
</p>

## v0.1.7

[GitHub Release `v0.1.7`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.7) · [ADR-0025](adr/0025-css-modules-bundle-and-ci-optimization.md)

- 为「概览」新增分成员 Token 用量与缓存命中率明细，优化配置浮层的视口高度自适应，并完成 CSS Modules 与客户端产物体积瘦身。
- 引入五名智能体协作搭建网页合成器的 **Neon Synth Studio** 实机展示。

<p align="center">
  <a href="images/board.png"><img src="images/board.png" width="48%" alt="Neon Synth Studio 主对话与带序号的看板交接消息"></a>
  <a href="images/synth.png"><img src="images/synth.png" width="48%" alt="五名智能体协作开发的 Neon Synth Studio 网页合成器"></a>
</p>

## v0.1.6

[GitHub Release `v0.1.6`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6) · [ADR-0023](adr/0023-swarmit-command-and-beat-compatibility.md) · [ADR-0024](adr/0024-in-chat-settings-and-volatile-profile-config.md)

- 确立 `/swarmit` 为主命令（将 `/beat` 设为兼容别名），推出对话内 `/swarmit settings` 配置浮层：支持 `cordis.patch.yml` 原子写入、`--patch` 命令行覆盖只读拒绝及两级生效范围（即时生效 / 激活时锁定）。
- 加固尚未激活 Swarm 时的轮次锁控制与桌面端启动时序。

[![对话内 SwarmBeat 设置浮层与并发/工作区默认值](images/settings.png)](images/settings.png)

## v0.1.0 – v0.1.5

[v0.1.0](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.0) · [v0.1.4](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.4) · [v0.1.5](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.5) · [ADR-0017](adr/0017-explicit-forks-and-transcript-boundaries.md) · [ADR-0022](adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md)

- 奠定共享只读追加消息板、`@name` / `@all` / `@#channel` 唤醒路由、`swarm_wait` 延迟停泊、「成员」会话查看、会话面板入口、带工作区原子克隆的显式 `fork`、冷启动预设收敛以及重启后 `[reopened]` 连续续跑能力。

<p align="center">
  <a href="images/members.png"><img src="images/members.png" width="48%" alt="成员页展示各工作者模型、工作区与已读游标"></a>
  <a href="images/session.png"><img src="images/session.png" width="48%" alt="会话侧栏显示已完成的协作及全部工作者对话入口"></a>
</p>
