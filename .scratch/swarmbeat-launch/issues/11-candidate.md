# 11: 发布候选验收

**What to build:** 维护者在任何公开操作前，用同一份实际准备发布的包判断首发范围是否达标。生成可复核的候选报告、失败清单和发布演练记录。

**Blocked by:** [05 适配 0.2.2-rc.5](05-rc.md)、[06 适配 0.3.0-alpha.1](06-alpha.md)、[08 其他配置档案](08-profiles.md)、[09 安装来源与构建](09-install-sources.md)、[10 双语上手与展示](10-docs.md)

**Status:** done

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [x] 在干净的检出目录中完成 `pnpm run check`、打包冒烟和包内容检查。建议 CI 运行无需外部密钥的检查。记录提交、版本、依赖锁定、候选压缩包与 SHA-256，检查入口、类型、语言、图标和所需资产。
- [x] 将同一份预构建包用于三版 Web 与三版 Desktop 完整协作，记录六组独立结果。按规格验证全部适用的安装与加载样例，并附安装来源检查。最终核对声明范围和两种语言的支持矩阵。
- [x] 公开前检查 Git 跟踪的内部规划材料、历史中的敏感信息、绝对路径链接、截图和包内容，核实许可证、外部来源及归属。记录处理决定，不自动清理历史或删除内部文件。
- [x] 逐个核验六个维护 Skills，确保仓库规则与实际命令一致，贡献者工具不进入插件运行时。交付 release Skill，验证一次正常演练和一次阻断场景，默认不登录、不推送、不发布。
- [x] 报告列明每个失败、受阻、未测或不适用项，区分本地验证与待线上核实项。必测条件未通过则停止对外发行。候选内容变化后更新摘要并重新验证。

## Comments

2026-12-12 · **本地验收通过，暂停对外发行。** 必测项无失败、受阻或缺项。公开前须由维护者确认内部材料、历史信息、素材授权与归属。12、13 仍是草案。未登录、推送、发布、修改远端或使用个人配置。

### 候选包

[清单与演练结果](../evidence/11/dry-run.json) · [复现步骤](../../../.agents/skills/release/SKILL.md)

| 项目 | 本次记录 |
| --- | --- |
| 代码提交 | `e7cfa231a0d35e293c9c517a35a6cd61e1c19635` |
| 本地包 | `dsh-swarmbeat-0.1.0.tgz`，309422 字节，保留在 Git 之外 |
| SHA-256 | `26bf93d3ec0e7ae8858051e0cd211a76c2461290edafb5da440ffde76faf12b7` |
| pnpm-lock.yaml SHA-256 | `657c1015d98c1573b0502d821c83c0afc57a4d87bc7120a33d62281c72d1f81c` |
| 构建 | Linux x64，Node 24.24.0，pnpm 12.29.0，独立干净检出，冻结安装并跳过安装脚本 |

- `pnpm run check` 通过 30 个测试文件、159 项测试。jsdom 的 Canvas 提示未影响断言。`pnpm pack --ignore-scripts` 生成 30 个常规文件。对照构建逐一检查内容及清单，pnpm 省略 prepare。基准版源码宿主执行 `pnpm run test:pack-smoke "$ARCHIVE"`，真实安装后核对四个入口、相对导入、类型、六份语言包、双语详情、图标、补丁、客户端唯一注册及配置。
- [CI](../../../.github/workflows/check.yml) 仅读仓库，不保留检出凭据，执行冻结安装和工程检查。已核实 [checkout v7.0.1](https://github.com/actions/checkout/releases/tag/v7.0.1) 与 [setup-node v7.0.0](https://github.com/actions/setup-node/releases/tag/v7.0.0) 标签可访问。未运行远端 CI。

### 同包结果

使用独立临时 HOME、DSH_HOME 和工作区。Web 由对应 npm CLI 安装，Chrome 159.0.8154.58 无页面错误。Desktop 在 Electron 插件页安装，退出后由内置 CLI 卸载、重装。应用和内置 DSH 版本一致。真实宿主、会话和传输使用本机 HTTP 脚本化模型，未评估模型判断。各行链接为独立日志，全部首次运行通过。

| DSH 版本及标签提交 | Web | Desktop | Electron / Node | 其他配置档案 |
| --- | --- | --- | --- | --- |
| 0.2.2-rc.5 · `9c2670d` | [16 步](../evidence/11/web-rc/report.json) | [21 步](../evidence/11/desktop-rc/report.json) | 44.7.0 / 24.21.0 | [5 组](../evidence/11/profiles-rc.jsonl) |
| 0.2.3-alpha.4 · `da0d984` | [16 步](../evidence/11/web-base/report.json) | [21 步](../evidence/11/desktop-base/report.json) | 44.11.5 / 24.22.3 | [5 组](../evidence/11/profiles-base.jsonl) |
| 0.3.0-alpha.1 · `741a7ae` | [21 步](../evidence/11/web-alpha/report.json) | [26 步](../evidence/11/desktop-alpha/report.json) | 44.11.5 / 24.22.3 | [6 组](../evidence/11/profiles-alpha.jsonl) |

- 六组均验证普通会话、单次 /beat 目标、挂起与 #4 普通进度、#5 定向唤醒、四个面板、成员会话、图谱回放、#8 完成、禁用和再启用、重启回读、#9 重开、#10 再完成、卸载与普通会话。Desktop 四条只读 GET 返回 200，#5 与 #10 消息各一次，Web 档案未改变。
- Desktop 三版均为 Linux 源码开发应用。两个 0.2 版的官方启动脚本拒绝 Linux，借用 mac-x64 生成链接后仅调整临时运行时的 platform。新版直接接受 linux-x64。未验证旧版官方 Linux 支持、安装程序、打包发行版、Windows、macOS 或 Python 载荷。0.3.0-alpha.1 在 1280 × 791 双侧栏展开时两次出现聊天和活动左缘被遮挡，消息板完整，重启后恢复。可收起左栏，具体原因待查。
- 其他 16 组均由对应 CLI 安装本地压缩包。逐项核对[服务矩阵](../../../docs/profile-matrix.md)，启动见空闲核心，卸载后核心消失，两次最小操作及退出均通过。三版 sdk-minimal 均缺命令、子代理和连接服务，命令插件保持 pending。两版 0.2 的内置模板没有 sdk-preset，故不适用。无界面 /beat 协作未测。
- 基准 Web 的 [pnpm 12.29.0](../evidence/11/sources-12.log) 和 [11.28.5](../evidence/11/sources-11.log) 各六组通过。临时注册表、回环 HTTP 和本地文件共用原包。两种宿主加载同一已构建目录。Git 从上述提交构建，先拒绝、再仅批准该版本。均核对来源、加载、卸载和重启。pnpm 11 两组目录移除后留下未激活的链接，清理临时档案前已确认入口消失。线上 GitHub、npm、Release、市场与索引未测。

### 六个维护 Skills

六份 SKILL.md 均通过 quick_validate，检查了相对链接及 [AGENTS.md](../../../AGENTS.md) 的命令。测试计数有重叠。

| Skill | 复核记录 |
| --- | --- |
| swarm-protocol | 按三条命令分别通过 9、3、10 项，含历史会话与唤醒守卫 |
| swarm-ui | 客户端及 Playground 80 项通过，复核 [03 主题和尺寸](03-identity.md)及真实宿主插槽。未穷举每版键盘和主题组合 |
| dsh-integration-test | 上表六份报告的步骤、宿主版本、插件版本、提交、摘要及退出状态一致 |
| dsh-compatibility | 活动与客户端 19 项通过。[两版 app-boot 及 peer 结果](../evidence/11/compatibility.json)均接受对应版本、拒绝 0.3.0-alpha.2，RC 另核[拆包前接口](05-rc.md) |
| project-docs | 双语测试 2 项通过。人工核对两份 README 的版本、安装、活动入口和限制，复核[新环境上手记录](10-docs.md)与包内详情 |
| release | 正常演练退出 0。[空目录和受损报告](../evidence/11/blocked.log)均退出 1，后者分别移除 4 个步骤并替换一份摘要 |

初次汇总将 Web 没有 Desktop 版本字段误判为失败。`d5319f0` 仅修正贡献者检查及测试，同时补查启用、成员聊天、Desktop 初始化和新版活动步骤。原始日志未更改。重跑工程检查 161 项通过。在同一干净目录重建后用 `cmp` 核对与原包逐字节一致。另一路径构建的 CSS Modules 标识不同，影响 client.js 及其映射，未将该构建用于验收。包内未发现个人或临时绝对路径。包内容变化必须生成新摘要并重跑全部验证。

### 公开内容审查

- 完整本地仓库在候选提交有 383 个跟踪文件，含 .scratch 的 83 项。审查当时全引用 75 次提交及 1079 个不同文件对象，含候选的 73 次提交。逐一检查可达文本和提交说明中的常见令牌、私钥、认证 URL、赋值、邮箱及路径。命中为测试数据、回环地址解析、UI 变量等，未发现可确认的真实凭据。启发式检查不覆盖未获取引用、不可达对象或任意编码秘密。
- ADR-0006、0009、0013 中 4 个个人目录链接已改为相对链接。旧提交仍有个人路径，提交元数据含一个非匿名联系地址。保留全部工单、草案和历史，由维护者确认公开范围。压缩包未含内部文件、测试或 Skills。8 个映射含 126 条源码内容，无外部依赖源码路径。README 的演示图、字标和贡献指南依赖仓库，待核实公开页面渲染。
- 21 个 PNG 路径对应 19 份不同图像，两张 README 图与 07 的桌面截图一致。复核截图与图像元数据，未见真实任务、用户路径、凭据、文本或 EXIF 块。三份 SVG 均自包含，市场图源自插件图标。注明 DSH 为运行时和截图来源，Antigravity 为协作灵感。A2 原稿与字形及截图的发布权待维护者确认。
- 包清单与 LICENSE 同为 MIT，包内 LICENSE 与仓库一致。基准安装 3 个直接依赖及 12 个 peer 清单均声明 MIT，未审定传递依赖或全部权属。仓库字段仍指向原实际地址，公开仓库与 npm 归属待 12 核实。

### 按原摘要复核

从包含本报告的仓库根目录执行，使用上述工具链。将 `ARCHIVE` 设为保留的原包绝对路径。先核实原包，再把受检产物放入独立检出。此步骤复查证据，重新执行完整验证请按 release Skill 操作。

```sh
set -eu
root=$(pwd)
proof="$root/.scratch/swarmbeat-launch/evidence/11"
expected=26bf93d3ec0e7ae8858051e0cd211a76c2461290edafb5da440ffde76faf12b7
test "$(sha256sum "$ARCHIVE" | cut -d' ' -f1)" = "$expected"
pnpm install --frozen-lockfile --ignore-scripts
work=$(mktemp -d)
git worktree add --detach "$work" e7cfa231a0d35e293c9c517a35a6cd61e1c19635
tar -xzf "$ARCHIVE" -C "$work" --strip-components=1 package/lib
(cd "$work" && node "$root/scripts/release.ts" "$ARCHIVE" "$proof") > "$work/result.json"
cmp "$work/result.json" "$proof/dry-run.json"
rm "$work/result.json"
git worktree remove "$work"
```
