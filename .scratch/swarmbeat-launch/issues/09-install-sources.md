# 09: 安装来源与构建

**What to build:** 在不公开发布的情况下，验证每种安装来源能提供正确的 Host 与客户端产物，让用户能判断何时需要自行构建。

**Blocked by:** [01 独立包名](01-bundle.md)

**Status:** done

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [x] 以干净 Web 配置档案逐项验证临时注册表精确版本、固定 Git 提交、预构建本地包与远程包、已构建目录。分别记录来源解析、包身份、真实加载、卸载和必要的构建授权。
- [x] Git 验证从未预置构建产物的检出开始。核对开发 pnpm 12 与宿主内置 pnpm 11 的差异、准备脚本、依赖安装和允许的构建步骤，给出无须源码构建的替代路径。
- [x] 保留 npm CLI 和已构建的相邻 DSH 源码两种联调方式，验证动态客户端可发现。不得修改上游仓库或以单独补丁替代完整包合集安装。
- [x] 使用受控本地服务模拟外部来源，无法等价复现的公开 GitHub、npm 或 Release 下载步骤明确留至 12。不得将模拟结果写为线上通过。

## Comments

2026-12-12 · Linux x86_64 · Node 24.24.0 · Web 0.2.3-alpha.4 · [复现方法](../../../docs/agents/install-sources.md) · [验证脚本](../../../scripts/test-install-sources.ts)

验证提交 `b136f472cdea257f10bb8a965039f92045f70b99`，`dsh-swarmbeat@0.1.0` 的本地开发压缩包 SHA-256 为 `c81b2b41bd773e1c6964afd93ef04b065f7b17d67345e1b716c9f8f6779871e5`。注册表和两种压缩包来源共用这份文件。每一行均由 CLI 在独立临时 HOME、DSH_HOME 和 DSH_AGENTS_HOME 中安装到 web 配置档案。

| 安装来源 | 解析结果与构建 | pnpm 12.29.0 | pnpm 11.28.5 |
| --- | --- | --- | --- |
| 临时注册表 | `dsh-swarmbeat@0.1.0`，精确版本，命中元数据与包下载，核对锁文件完整性 | 通过 | 通过 |
| HTTP 压缩包 | 127.0.0.1 随机端口的 .tgz 地址，直接下载预构建包 | 通过 | 通过 |
| 本地压缩包 | `file:` 绝对路径，直接使用预构建包 | 通过 | 通过 |
| 固定 Git 提交 | `git+file` 指向上述完整 SHA，先验证构建被拒，再仅批准该提交并重试 | 通过 | 通过 |
| 已构建目录 | `link:` 指向已安装依赖且构建完成的插件目录 | 通过 | 通过，残留未激活链接 |
| DSH 源码与已构建目录 | 另用已构建宿主副本加载同一插件目录 | 通过 | 通过，残留未激活链接 |

- 安装后确认包名、版本、依赖来源和唯一的包合集声明。启动真实 Web，使用本次启动的临时 Cookie，向 `/api/agy-swarm/snapshot?swarmId=verify` 发出只读请求，收到插件专属的 `{"error":"swarm verify not found"}`。在宿主注入的动态模块列表中确认唯一的 `dsh-swarmbeat`，取回模块并验证注册标识。包管理器报告宿主提供的同伴依赖警告，未使用强制安装。
- `dsh plugin --profile web remove dsh-swarmbeat` 后，依赖和包合集声明均移除。重启后客户端和上述路由均消失。pnpm 11.28.5 移除目录依赖时在档案的 node_modules 中留下指向原目录的符号链接，脚本在保留链接的情况下验证重启，然后清理临时档案。pnpm 12.29.0 会移除链接。
- 基线 `1db674c` 在两版 pnpm 上都先拒绝 Git 构建。将本地 Git 提交对应的精确键写入临时档案的 `allowBuilds` 后，pnpm 11 报 `ERR_PNPM_UNSUPPORTED_ENGINE`。临时检出验证 pnpm 11.28.5 使用原锁文件可安装、prepare 并完成工程检查，故调整 pnpm 下限。Git 检出没有 lib 和 node_modules，执行依赖安装，工作区只允许 esbuild 的依赖脚本，`tsx scripts/prepare.ts` 调用类型与入口构建。无法批准构建时改用受信的预构建压缩包。
- 以 `git clone --local --no-hardlinks` 复制 DSH 标签 `dsh-v0.2.3-alpha.4`（`da0d984`），pnpm 11.28.5 冻结安装后 `build:artifacts` 全部八项通过。原宿主仓库未写入，未使用独立补丁。另在隔离档案通过 `DSH_REPO_DIR` 调用 `pnpm run dev:dsh:link -- --skip-build` 成功。
- 临时注册表的版本时间是测试数据，普通依赖仍从 npm 获取。Git 使用本地 `git+file`，HTTP 使用回环地址。公开 GitHub、npm 和 Release 的实际下载留到 12。本项验证真实 Host 加载和客户端发现，浏览器协作与桌面应用另验，11 需要用最终候选包重跑。

本轮两版 pnpm 各六行全部通过，包含上述已记录的 pnpm 11 目录链接残留。插件 `pnpm run check` 在 12.29.0 和放宽引擎后的 11.28.5 临时检出中均通过 151 项测试。
