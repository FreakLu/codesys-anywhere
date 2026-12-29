# CODESYS Anywhere

[English](README.md) · 简体中文

在 Windows、macOS 或 Linux 的 VS Code 中编辑 IEC 61131-3 结构化文本（ST）。**CODESYS Bridge** 常驻 Windows CODESYS，负责打开工程、读写对象、调用编译器和保存工程。VS Code 插件、命令行和 AI Agent 的 MCP 工具共用同一个同步内核。

**首次使用建议从副本开始。** 向导保留原文件，日常保存写入独立的工作副本。验收后再决定是否采用这个副本。本项目由社区独立维护，与 CODESYS Group 没有隶属关系。

## 0.5.0 预览版 · 工程诊断

在 CODESYS Anywhere 面板点“工程诊断”，或用 CLI 的 `diagnose` 和 MCP 的 `codesys_diagnose_project`。离线仅检查工作区与已有编译记录。连接匹配的 Bridge 后可核对直接库依赖、版本差异、未列出程序调用的任务、重复 IEC 地址与读取缺口。相同地址可能属于不同设备，需结合设备路径人工核对。诊断不会触发同步、编译或保存。升级时请同时更新工作区 Bridge。

## 0.4.0 预览版

升级时先关闭旧 Bridge，安装新版 VSIX，再用“初始化工作区并部署 Bridge”按原映射重新部署、重启。请使用私有工程副本。仅检测到 3.5.15.0 或内置模拟器时才允许写回 IDE。其他版本仅供只读探索。新增读取接口已通过模拟测试，尚待真实 IDE 验收。

在独立侧栏选择“工程配置”查看可展开的只读快照，重新执行即可刷新。“当前能力”检查连接和写入前提。“检查 ST”按 GUID 对比已保存 ST、IDE 文本和私有 Git 基线，不验证设备配置、机器码或硬件行为。

| CLI 命令 | MCP 工具 |
| --- | --- |
| `capabilities` | `codesys_get_capabilities` |
| `integrity` | `codesys_check_integrity` |
| `inspect [分区]` | `codesys_inspect_project` |

CLI 路径见下文，可附加 `--workspace <工作区> --json`。分区包括工程 project、库引用 libraries、任务 tasks、设备 devices、总线连接器 buses、参数 parameters 和映射 io。可读取接口暴露的直接依赖与任务调用。参数值仅显示部分总线数字字段，不包含完整厂商配置和本机安装库清单。

仅 empty 表示确认暴露的集合为空。部分读取、失败或接口不可用时，查看 issues 和 manual，按提示在 CODESYS 中核对或手动修改，再重新读取。报告可能包含工程路径、库名和 I/O 信息，交给外部 AI 服务前请确认授权。

主要面板、菜单和报告跟随 VS Code 显示语言，未支持的语言回退英文。部分提示、技术字段和原生诊断保留原文。

## 使用前准备

| 使用场景 | 需要准备 |
| --- | --- |
| 编辑 ST | VS Code 1.90 或更新版本、可从终端调用的 Git。一个窗口打开一个本地工作区 |
| 真实编译 | Windows CODESYS V3.5、脚本支持、与工程匹配的设备描述和依赖库 |
| 跨电脑或虚拟机 | 编辑端和 Windows 都能读写的可信共享目录 |
| CLI、MCP 或参与开发 | Node.js 和 npm。模拟器及自动化测试还需要能执行 `python3` |

在 VS Code 的扩展面板选择 **… → 从 VSIX 安装**，选中本地安装包。也可以[从源码构建](#开发与模拟测试)。插件已包含 Windows Bridge 脚本，日常用 VS Code 无需配置 MCP。

## 第一次打开工程

在 VS Code 命令面板中运行 **CODESYS Anywhere: Get Started**。空窗口也可以开始。

| 你的情况 | 向导入口 | 接下来怎么做 |
| --- | --- | --- |
| Windows 上已有工程或库 | **Import an existing project or library** | 先在 CODESYS 保存并关闭工程，再从编辑端可见的任意位置选择 `.project` 或 `.library`。 |
| 有可用模板 | **Start from a template** | 选择已保存的工程或库作为模板。新工作区有独立副本，模板保留原样。 |
| 还没有工程和模板 | **New project without a template** | 在 Windows CODESYS 里新建一次工程，选择控制器和 ST，保存并关闭。回到向导选择这个文件，原工程无需放在指定目录。 |
| 之前已经配置过 | **Resume an existing workspace** | 选择含有 `.codesys-anywhere` 的根目录，保留本地修改和 Git 同步基线。 |

导入时选择一个 **Windows 能访问的父目录**。在 macOS 或 Linux 上，确认新工作区对应的 Windows 路径。自动建议的盘符需要与实际共享映射一致。如果原件只在 Windows 内可见，先将已保存的副本放到共享目录。

核对目标位置后点 **Create Workspace**。插件会避开重名目录，自动创建初始备份和工作副本、初始化本地 Git、部署 Bridge，并在新窗口打开工作区。向导只复制选中的文件。归档文件要先在 CODESYS 里还原，依赖库、设备包和外部资源需要在 Windows 环境中另行准备。

```text
Controller-workspace/
├── project/Controller.project       CODESYS 实际保存的工作副本
├── src/                            首次连接后生成的 ST 源码
├── .codesys-anywhere/
│   ├── original/                    初次导入备份，独立于滚动备份
│   ├── bridge/                      Windows 脚本和启动器
│   ├── backups/                     工程修改后的滚动备份
│   └── …                            配置、对象映射、状态和通信队列
├── .git/                           本地历史和独立的同步基线
└── .gitignore
```

VS Code 要打开**整个工作区根目录**。向导默认将工程二进制文件和运行数据排除在普通 Git 暂存范围外。ST 源码本身也可能包含商业机密，分享前请检查。工具不会自动配置远程仓库。

## 连接、编辑和保存

1. 在命令面板或插件面板选择 **Connect Workspace**。首次建议用 **Interactive** 模式，方便查看设备和缺库弹窗。Windows 本机和使用 Parallels 的 macOS 可以辅助启动。Linux 或其他虚拟机环境先在 Windows 运行 `.codesys-anywhere\bridge\start_codesys_daemon.bat`，再连接。每个工作区只运行一个 Bridge，也可选无界面的 Headless 模式。
2. 核对工程名和对象树。首次连接会导出 ST，再次连接同一工程会核对离线修改。开发另一个工程建议另开工作区。**Open / Switch CODESYS Project** 用于切换当前工作区内已有的工作副本。
3. 编辑 `src/**/*.st`。默认保存后稍等片刻会自动同步。Windows 端改了代码，可点 **Sync Now (3-Way)** 拉取。首次导出完成后，可以关闭虚拟机继续编辑，等 Windows 启动再连接。
4. 点 **Sync, Build & Save**。插件依次同步代码、重建应用或检查库对象。无冲突且编译零错误时，才会保存工作副本。请在 **问题（Problems）** 面板检查警告。编译失败时，修改可能仍留在 CODESYS 内存里。

| 状态或操作 | 含义 |
| --- | --- |
| Synced | 上一次同步时 ST 与 IDE 内存达成一致，工程保存和编译状态需要分别确认 |
| Build / Check Project | 检查当前 IDE 工程，将可定位的诊断映射到 ST 文件 |
| Save CODESYS Project | 单独保存 IDE 工程，不要求编译通过 |
| Git 提交 | 独立记录源码历史，不会替你保存 CODESYS 工程 |

默认关闭自动编译和自动保存二进制工程。希望编译通过才保存时，请保持自动保存关闭，使用 **Sync, Build & Save**。后续若在 Windows 继续开发，请打开工作副本，避免原件和副本分别产生修改。

## 状态与冲突处理

在左侧 **CODESYS Anywhere** 面板查看工程对象、同步和上次编译结果。Git 源代码管理面板仍管理自己的工作树。对象旁的 PENDING 表示有本地改动，包含未保存的编辑内容。保存源码后才能同步。

| 颜色 | 含义 |
| --- | --- |
| 灰 | Bridge 心跳过期或尚未连接、尚未编译 |
| 青 | 正在连接、同步或编译 |
| 绿 | Bridge 在线、上次同步一致或编译无错误和警告 |
| 黄 | 待同步、编译结果过期或有警告 |
| 橙 | PLC 已登录或登录状态未知，写入暂停 |
| 红 | 冲突、工程不匹配、同步或编译失败 |

Bridge 以心跳为准，默认有效期 8 秒，界面约每 2.5 秒刷新。OFFLINE 时仍可查看冲突和上次编译结果。SYNCED 比较本地和上次同步基线，Windows 端另有修改时请再执行 Sync。

1. 非重叠编辑自动合并。若出现 CONFLICT，点击对象或 **MERGE**。原生三方编辑器默认左上为 CODESYS，右上为本地，下面为结果。布局取决于 VS Code 设置。内部合并命令不可用时，自动打开 CODESYS 与可编辑结果的双栏对比。
2. 逐段选择或编辑，检查完整结果并保存 result.st。草稿保存在工作区的 .codesys-anywhere/conflicts/，关闭编辑器或保存草稿都不会提交结果。该目录含源码，按私有数据保管。
3. 返回对象对应的冲突行，点 **APPLY** 并确认。两端内容变化时重新同步并复核。**LOCAL** 和 **REMOTE** 会整份选用本地或 CODESYS 版本。删除冲突用 **DIFF** 核对，若 IDE 已删除对象，先将需要的本地文本另存到 src 外，再确认删除并按需重建对象。
4. 执行 **Sync, Build & Save** 验证并保存工程副本。

## 异常恢复和升级

| 现象 | 怎么处理 |
| --- | --- |
| Bridge 离线或没有对象树 | 检查 Windows 盘符映射、CODESYS 配置和依赖库，启动 Bridge 后使用 **Connect Workspace**。 |
| PLC 已登录或登录状态未知 | 先保留本地修改，确认活动应用已退出登录、在线接口可用后再重试。工具不提供 PLC 登录、下载、启停、在线修改或变量写入。 |
| 同步冲突 | 在冲突对比中核对本地和 IDE 内容，确认保留哪一版后再同步、编译。 |
| 工程不匹配或 Git 基线不一致 | 暂停写入，保留 `src/` 和工作副本。确认连接的是预期工程。基线不一致时，将已保存的工程导入新工作区，再对比并恢复未同步修改。 |
| 工作区忙 | 等另一个客户端完成。异常退出后检查 `.codesys-anywhere/operation.lock`，确认没有写入进程后才可清理遗留锁。 |
| 从旧版本升级 | 保存 IDE 中的待处理修改，停止旧进程，安装新版 VSIX 后重新启动 Bridge。手动启动时，先用 **Initialize Workspace & Deploy Bridge** 按原映射部署，再运行新启动器。保留已有 Git 和运行数据目录。 |

Bridge 通过共享文件队列通信，请使用可信的私有共享目录并限制写入权限。工作区中没有完整的 CODESYS 安装环境和全部外部依赖。

## CLI 和 AI Agent

从构建好的工具仓库根目录运行，按实际情况替换工作区路径和工程文件名。保留 CLI 文件旁的 `bridge-bundle/` 目录。

```sh
node packages/agent-tools/dist/codesys-anywhere.cjs status --workspace "<工作区>" --json
node packages/agent-tools/dist/codesys-anywhere.cjs launch-daemon --workspace "<工作区>" --json
node packages/agent-tools/dist/codesys-anywhere.cjs open project/Controller.project --workspace "<工作区>" --json
node packages/agent-tools/dist/codesys-anywhere.cjs sync --build --save --workspace "<工作区>" --json
```

打开工程前核对 `data.bridgeOnline` 和目标路径。CLI 退出码 `0` 表示命令成功，`1` 表示执行异常，`2` 表示操作未达成，例如排队、冲突或编译错误。状态查询本身成功时，Bridge 仍可能离线。带编译的同步还应检查 `data.status` 和 `data.buildResult.errors`。

在插件中选择 **Copy AI Agent MCP Configuration**，或使用同一个 CLI 文件加 `mcp --workspace "<工作区>"` 启动标准输入输出模式的 MCP 服务。为兼容旧客户端，保留了 `codesys_launch_daemon` 等命令和旧心跳字段。另见 [Agent 使用说明](skills/codesys-anywhere/SKILL.md)。

## 开发与模拟测试

在工具仓库根目录按需运行以下命令。模拟器运行期间会占用当前终端，打包时请另开终端。

```sh
npm ci
npm run build
npm test
npm run demo:mac
npm run package:vsix
```

Demo 使用 Python 模拟器。用 VS Code 打开终端打印的目录，在模拟 ST 实现区加入 `@ERROR_C0046(Typo);`，执行 **Sync, Build & Save** 观察错误定位。删除标记并再次验证，用 Ctrl+C 停止演示。也可用 `npm run demo:mac -- "<空目录>"` 指定独立环境。

自动化测试采用合成数据和模拟运行环境。之前的 SP15 联调结果不能覆盖新版、所有 CODESYS 补丁版本、控制器和虚拟机组合。采用工作副本前，请在可丢弃的工程副本上验证本机环境。

[架构](docs/ARCHITECTURE.md) · [同步机制](docs/SYNC_MODEL.md) · [上游调研](docs/UPSTREAM.md) · [路线图](docs/ROADMAP.md)

MIT © FreakLu。Git 基线与原生 XML 调研参考了 [ArthurkaX/cds-text-sync](https://github.com/ArthurkaX/cds-text-sync)。详见 [许可证](LICENSE) 和 [第三方声明](THIRD_PARTY_NOTICES.md)。
