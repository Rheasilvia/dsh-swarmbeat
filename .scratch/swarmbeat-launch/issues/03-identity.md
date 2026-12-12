# 03: 蜜蜂标志与横版字标

**What to build:** 让读者在 GitHub、DSH 内和市场卡片上认出同一只 A2 蜜蜂。以已选预览为造型依据，提供可用于两种主题的独立资产和展示样张。

**Blocked by:** None (can start immediately)

**Status:** done

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [x] 保留对称的气泡双翼、短尾、六边形头部与三段蜂蜜金腹部。浅色用近黑双翼与字标，深色用浅色双翼与字标。无阴影、底板或附加标语。
- [x] 横版左图右字，准确拼写 SwarmBeat。按约 720 像素宽及窄屏预览，等比缩放且无裁切，副标题可独立翻译。
- [x] DSH 包合集、工具和命令子入口都有可解码的自包含 SVG。同步客户端小图形，在 14、16 和 36 像素下检查双翼轮廓、留白及对比度。市场版本提供方形 PNG，建议 180 像素。
- [x] 验证生产打包包含运行所需资产，浅深色对照图覆盖空状态、活动和完成态。排除仅用于评审的素材。
- [x] 交付 swarm-ui Skill，说明如何用 Playground 复现视图，并核对真实插槽、主题、键盘、无障碍和截图。后续真实宿主证据由 04、07 和 11 复用。

## Comments

2026-12-12，在 `sb/task-03` 从 `d8b2b7a` 独立验收。

- [浅色横版](../../../docs/brand/swarmbeat-light.svg)与[深色横版](../../../docs/brand/swarmbeat-dark.svg)按 A2 预览绘制路径，字标不依赖字体。将[插件图标](../../../assets/icon.svg)在浅色模式绘制到 180 × 180 透明画布，导出[市场 PNG](../../../docs/brand/market.png)。Chrome 159 实测两类 SVG 和 PNG 解码成功。
- `pnpm run dev:playground` 打开 `/brand.html?theme=light` 或 `/brand.html?theme=dark`。在 752 像素视口显示 720 × 150 字标，在 320 像素视口显示 288 × 60。样张可核对 14、16 像素客户端图形、36 像素自适应图标与三种状态。活动样例来自 Stall，协调者运行中，两名工作者暂时等待。Tab、Enter 打开看板，Tab、右箭头从 Board 切到 Members。
- [浅色常规](../evidence/03/light-752.png) · [深色常规](../evidence/03/dark-752.png) · [浅色窄屏](../evidence/03/light-320.png) · [深色窄屏](../evidence/03/dark-320.png)
- 测试先发现旧图标缺少品牌标题、两版字标和 PNG 缺失、样张入口不能打开对应活动看板。修正后 `pnpm run check` 通过 27 个文件、145 项测试，含 axe 检查。jsdom 未覆盖色彩对比度，已在上述浏览器样张目检。用 `pnpm pack --ignore-scripts` 和 `tar -tzf` 核对运行图像只有 `assets/icon.svg`，与工作树逐字节一致，包合集、工具和命令均解析到这里。审核素材与 Playground 未打包。此检查采用 01 合入前清单。
- [swarm-ui](../../../.agents/skills/swarm-ui/SKILL.md) 已通过 quick_validate。以上为本地样张，真实 Web、Desktop 和最终候选包的插槽验收由 04、07、11 记录。
