# 01: 独立包名

**What to build:** 让用户从预构建包安装 SwarmBeat，并能从 DSH 插件列表、Host 组合和动态客户端加载记录确认来源。此项先在开发基准版验证包身份，协作流程由 04 验收。

**Blocked by:** None (can start immediately)

**Status:** done

[发布规格](../spec.md) · [审阅单](../review.md)

## 验收条件

- [x] 产物的包名为 dsh-swarmbeat。仓库元数据以经核实的实际地址为准。尚未改名的远端不能冒充已公开的新仓库。
- [x] 在干净配置档案中从压缩包安装，Host、工具、命令三个入口能解析，客户端按相同包标识加载一次。语言包、图标、补丁与类型声明均可从安装后的包中读取。
- [x] 把动态加载测试、开发联调和打包冒烟的断言一并迁移。负例能发现仍指向旧 npm 包或错误客户端标识的产物。
- [x] 保留旧记录类型、磁盘位置、HTTP 资源路由和工具名。清点文档与开发入口中的旧名称，区分历史引用与会导致误装的安装指令。
- [x] 提供产物内容清单、包标识与安装日志。测试不依赖已发布的新包，不从公共注册表下载同名旧包。

## Comments

2026-12-12 · Linux x86_64 · Node 24.24.0 · pnpm 12.29.0 · DSH 0.2.3-alpha.4 · Chrome 159

在基线 `d8b2b7a` 上构建此工单的开发验证包 `dsh-swarmbeat-0.1.0.tgz`，SHA-256 为 `5a8574710905023ae94a2b803af480ddc9a88ed9057a4493de39538d56238f84`。范围仅含包身份与加载，后续工单另验命令、视觉资产和协作，发布候选需重新打包取证。

`pnpm pack` 共输出 28 个文件，包括 `package.json`、`README.md`、`LICENSE`、`docs/DETAIL.md`、`cordis.patch.yml`、`assets/icon.svg`，根、工具及命令各两份中英文 JSON，`lib/{index,tools,commands,client}.js` 及映射，`lib/types/{index,tools,commands,client/index}.d.ts` 及映射。

使用全新临时 DSH_HOME，安装日志摘录如下。配置档案的依赖值为本地 file 压缩包路径。pnpm 报告 12 项宿主同伴依赖警告，未强制安装。

```text
$ dsh plugin --profile web add "$ARCHIVE"
+ dsh-swarmbeat 0.1.0
$ dsh plugin --profile web list --depth 0
└── dsh-swarmbeat@0.1.0
$ dsh web --dump-config
# == dsh-swarmbeat
- id: swarmbeat
  name: dsh-swarmbeat
- id: swarmbeat-tools
  name: dsh-swarmbeat/tools
- id: swarmbeat-commands
  name: dsh-swarmbeat/commands
```

- 用 `dsh web --host 127.0.0.1 --port 0 --no-open` 启动，真实 Chrome 中关闭首次引导，Plugins 页显示 SwarmBeat。记录并转发真实 `window.__ModuleLoader__.load` 调用，104 项注册中仅一项 ID 为 `dsh-swarmbeat`。未输入凭据或调用模型。
- 旧清单、旧客户端注册和旧联调断言分别在迁移前失败。迁移后 `pnpm run check` 通过 141 个测试，另一个临时 DSH_HOME 中 `pnpm run dev:dsh:link -- --skip-build` 通过。`pnpm run test:pack-smoke` 在独立档案中验证安装包入口、声明、语言包、图标、补丁与注册。
- `git remote get-url origin` 核实仓库仍为 `Rheasilvia/dsh-agy-swarm`，保留仓库地址。历史 ADR、旧工单、两项偏好存储键保留原标识。README 安装示例使用本地压缩包。协议记录、磁盘定位、资源路由与工具名保持兼容。
- 补充负例。在独立临时副本的 `lib/tools.js` 引用未随包发出的 `./shared-missing.js`，原冒烟错误通过。增加递归检查后，同一负例在安装目录报告缺失文件，原始包仍通过。该检查覆盖四个入口的相对导入，宿主提供的依赖仍由真实 Web 验证。
