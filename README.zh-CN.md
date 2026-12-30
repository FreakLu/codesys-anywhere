<p align="center"><img src="assets/brand/app-icon-256.png" width="104" alt="CODESYS Anywhere"></p>

# CODESYS Anywhere

[English](README.md) · 简体中文

**CODESYS Anywhere 让你在 VS Code 里直接编写 CODESYS 工程的结构化文本（ST），也让 AI 智能体能通过 MCP 和命令行读懂现有 PLC 工程。**

接手一套老设备的程序，先弄清楚哪个任务调用了主程序、依赖哪些库、上次编译出了什么错。你可以在侧栏自己查，也可以让智能体沿着任务调用找到对应的 ST 文件。改完代码按保存，修改会同步到 Windows 上的 CODESYS 工作副本。编译仍由工程原来的 CODESYS 环境完成。

- [安装 VS Code 插件](#安装插件) · 编辑 ST、双向同步、处理冲突、查看编译诊断。
- [只用 MCP 或命令行](#cli-和-ai-agent) · 不装 VS Code，直接接入智能体或已有脚本。
- [从一个变量查起](#从一个变量查起) · 找赋值位置、追联锁条件、核对嵌套库参数，还能比对两个工程的 CAN 收发。
- [配置工作区和 Bridge](#第一次打开工程) · Windows 本机或跨系统共享目录。

![待同步、同步中、冲突、写入受限、离线和恢复同步后的历史差异](docs/media/sync-and-review.gif)

*演示使用虚构工程和变量。也可以单独看[同步静态图](docs/media/sync-workbench.png)和[历史静态图](docs/media/dual-rail-history.png)。*

**建议先用副本。** 导入向导保留原文件，日常修改都在工作副本上完成。检查过结果，再决定是否采用这个副本。本项目由社区独立维护，与 CODESYS Group 没有隶属关系。

## 兼容性

已在 CODESYS V3.5 SP15（3.5.15.0）的工程副本上验证两种用法：macOS 上的 VS Code 连接 Parallels 中的 Windows，以及 VS Code 和 CODESYS 同在 Windows 11 ARM64 中运行。两种用法都通过了双向保存和冲突处理。Windows 测试复用了共享工作区。

Linux ARM64 已通过构建、模拟同步和打包测试，尚未与真实 IDE 联调。其他 IDE 版本请按只读方式评估。写入仅开放给识别为 3.5.15.0 的 IDE 和模拟器。

**仅用于离线开发。** PLC 已登录或状态未知时禁止写入。未在真实 PLC 登录状态下验收。先用工程副本检查本机环境。

## 安装插件

编辑端需要桌面版 VS Code 1.90 或更高版本，以及 Git。打开 VS Code 终端，运行 `git --version` 确认可用。要双向同步和编译，还需要在 Windows 上准备好支持脚本的 CODESYS V3.5 SP15（3.5.15.0）、设备描述和工程依赖库。使用虚拟机或另一台电脑时，请准备两端都能读写的私有共享目录。

**手里已有 VSIX？** 打开 VS Code 的 **扩展 → … → 从 VSIX 安装…**，选中 `codesys-anywhere-*.vsix`。安装包已经包含 Bridge 脚本。直接安装插件不需要 Node.js、Python 或 MCP 客户端。

**从 GitHub 开始？** 先看 [Releases](https://github.com/FreakLu/codesys-anywhere/releases) 的附件里有没有 `.vsix`。如果没有，需要用 Git、Node.js 22 或更高版本和 npm 从源码构建。源码 ZIP 不能直接安装。已经下载并解压了 ZIP 的话，在包含根目录 `package.json` 的文件夹里打开终端，从 `npm ci` 开始执行。

```sh
git clone https://github.com/FreakLu/codesys-anywhere.git
cd codesys-anywhere
npm ci
npm run build
npm run package:vsix
```

构建结束后，安装包就在仓库根目录。按上面的方式安装，按提示重载窗口。在扩展面板搜索 `@installed CODESYS Anywhere`，应能看到 **CODESYS Anywhere**。如果活动栏没有显示立方体图标，可以在命令面板运行 **CODESYS Anywhere: 开始使用**。

### Git 和 ST 高亮

在运行 VS Code 或 CLI 的系统安装 [Git](https://git-scm.com/downloads)。Windows 可在 PowerShell 执行 `winget install --id Git.Git -e --source winget`。安装后完全退出终端和 VS Code，重新打开并运行 `git --version`。只运行 Bridge 的 Windows 不需要额外安装 Git。

推荐在扩展面板搜索 `@id:serhioromano.vscode-st`，安装 [Structured Text language Support](https://marketplace.visualstudio.com/items?itemName=serhioromano.vscode-st)。演示里的 ST 高亮需要语言扩展，配色随主题变化。高亮不影响同步和编译。

### 让 Windows 找到工作区

两个程序都在 Windows 上时，直接使用本地文件夹。Mac 或 Linux 上编辑时，在虚拟机的共享文件夹设置中添加专用目录，允许双向读写。没有共享文件夹功能时，可以用受限的 SMB 共享，在 Windows 文件资源管理器里将它映射为网络驱动器。只向可信账户开放，别把整个个人目录共享出去。

例如把宿主机的 `Projects` 映射到 Windows 的 `Z:\`，工程目录 `Projects/MyController` 对应 `Z:\MyController`。在两端用一个空白文件确认同一目录能读写，再把 **工作区根目录** 的 Windows 路径填入向导。不要填工程文件或 `src`，也别同时开两个同步客户端。

**遇到 `dubious ownership`？** 在 Windows 工作区终端运行 `git status`，确认 Git 显示的网络路径属于自己的工作区。仅在确认可信后执行 Git 提示的那条 `safe.directory` 命令。保留原样的 `%(prefix)` 和斜杠，不要用通配符。再次运行 `git status`，历史会自动重试。仍未恢复时执行 **Developer: Reload Window**。

## 第一次打开工程

打开空窗口或单个本地文件夹，点击活动栏里的立方体图标。下表对应侧栏欢迎页的选项。

| 选择 | 适用情况 |
| --- | --- |
| **导入 CODESYS 工程** | 先在 CODESYS 保存并关闭原件，再选择 VS Code 能访问的 `.project` 或 `.library` 文件。 |
| **从模板开始** | 以保存好的工程或库为模板创建独立副本。 |
| **尚未创建工程？** | 在 Windows CODESYS 中新建工程，选择控制器和 ST，保存并关闭。回到 VS Code 选择文件。 |
| **打开已有工作区** | 选择含有 `.codesys-anywhere` 的工作区根目录，保留本地修改和同步基线。 |

已打开空文件夹时默认直接使用当前目录，也可点 **创建独立工作区**。空窗口导入时选择 Windows 可见的父目录，可修改建议的工作区名称。普通目录会先询问初始化位置。已有 `src`、`project` 或 `.codesys-anywhere` 时请选择独立目录或打开已有工作区。在 macOS 或 Linux 上，确认新工作区对应的 Windows 路径。自动建议的盘符需要与实际共享映射一致。如果原件只在 Windows 内可见，先将已保存的副本放到共享目录。

核对目标位置后点 **创建并在 CODESYS 中打开**，也可只点 **创建工作区**。插件会避开重名目录，自动创建初始备份和工作副本、初始化本地 Git、部署 Bridge，并打开工作区。向导只复制选中的文件。归档文件要先在 CODESYS 里还原，依赖库、设备包和外部资源需要在 Windows 环境中另行准备。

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

### 安装和启动 Bridge

Bridge 是在 Windows CODESYS 里运行的一组脚本。**导入工程时插件会自动把它放到工作区**，不用另下安装程序，也不用在虚拟机里再装一遍 VS Code。用 Windows 文件资源管理器打开工作区的 `.codesys-anywhere\bridge`，应能看到 `start_codesys_daemon.bat` 和 `codesys_anywhere_daemon.py`。

缺少文件时，在 **工具与设置 → 高级操作 → 部署 Bridge…** 确认映射路径和源码目录。手动启动时可以在同一菜单选择 **复制 Windows 启动脚本路径**，粘贴到 Windows 文件资源管理器地址栏。已有 Bridge 正在运行时不要重复启动。Parallels 自动启动需要 Mac 能找到虚拟机应用并能打开批处理文件，否则使用下表的手动方式。

如果刚才选择了 **创建并在 CODESYS 中打开**，请等首次连接完成。否则在 VS Code 打开工作区根目录，点击 **打开 CODESYS 工程**，或在命令面板执行 **CODESYS Anywhere: 连接工作区**。插件激活后会监测工作区。Bridge 在 Windows 的 CODESYS 进程内运行，单独双击 CODESYS 桌面快捷方式不会启动工作区的 Bridge。

| 当前情况 | 操作 |
| --- | --- |
| Windows 本机，或使用 Parallels 的 macOS | 点击 **打开 CODESYS 工程**，Bridge 离线时默认交互启动。请在 Windows 处理设备或缺库弹窗。后台模式保留在 **工具与设置 → 高级操作 → 启动 Bridge**。连接成功后插件会打开绑定的工作副本。 |
| Linux 或其他虚拟机 | 先在 Windows 运行 `.codesys-anywhere\bridge\start_codesys_daemon.bat`，再在 VS Code 选择 **连接工作区**。 |
| 已经打开工作副本，但 Bridge 离线 | 在 CODESYS 的 **工具 → 脚本 → 执行脚本文件** 中选择工作区下的 `.codesys-anywhere\bridge\codesys_anywhere_daemon.py`。目录隐藏时可在文件名框粘贴完整 Windows 路径。然后回到 VS Code 连接工作区。 |

每个工作区只运行一个 Bridge。**启动 Bridge** 只启动服务，**连接工作区** 还会打开目标工程并核对 ST。首次连接会导出 ST。编辑前核对工程名和对象树，独立工程建议分开建工作区。

### 日常编辑

1. 在 VS Code 保存 `src/**/*.st`。默认等待 300 毫秒再发起同步。CODESYS 标题栏有星号时，工作副本仍需保存到磁盘。
2. 在 CODESYS 按 **Ctrl+S** 保存工作副本。开启“保存时自动同步”后，插件约每 2.5 秒检查一次保存记录，同步本身还需要一些时间。VS Code 有未保存的 ST 编辑时，自动拉取会等待。需要立即与 IDE 内存中的代码比对时，可点 **立即同步**。
3. 首次导出后可以关闭 Windows，在 VS Code 离线编辑。若只开了 CODESYS，请在退出前保存工作副本。两端重新可用后，选择 **连接工作区** 核对双端修改，遇到冲突先处理。
4. 点 **编译并保存**，插件会重建应用或检查库对象。无冲突且编译零错误时才保存工作副本。在 **问题（Problems）** 面板查看警告。编译失败时，修改可能仍留在 IDE 内存中。

| 状态或操作 | 含义 |
| --- | --- |
| 已同步 | 上一次同步时 ST 与 IDE 内存达成一致，工程保存和编译状态需要分别确认 |
| 仅编译 | 检查当前 IDE 工程，将可定位的诊断映射到 ST 文件 |
| 保存工程 | 单独保存 IDE 工程，不要求编译通过 |
| Git 提交 | 独立记录源码历史，不会替你保存 CODESYS 工程 |

默认关闭自动编译和自动保存二进制工程。希望编译通过才保存时，请保持自动保存关闭，使用 **编译并保存**。后续若在 Windows 继续开发，请打开工作副本，避免原件和副本分别产生修改。

### 切换分支、回退和合并

照常用 VS Code 的源代码管理或 Git 命令行。切换分支、检出历史提交或执行 `revert` 后，只要是已有对象的普通 ST 变化，开启自动同步并连接到正确的工作副本后，插件会在收到文件变化时重新比较两端。**查看旧代码也可能改变 IDE 内存。** 只想看历史时，请用 Git 的差异视图。

- **Git 有冲突**时，在源代码管理中解决、保存并暂存文件，然后完成合并或继续变基。插件等待 Git 结束。若 CODESYS 没有独立修改，合并结果会直接同步过去，无需再次处理。若工程端也改了同一段且无法自动合并，才需要处理双端冲突。
- **出现对象增删**时，点击 **查看对象变更**，核对路径和当前分支再决定是否应用。重命名可能会删除旧对象再创建新对象，标识可能改变。审核期间发生变化需要重新检查。
- **写入途中切换了分支**时，请先在 **工程检查** 中核对双端内容。已经发给 IDE 的请求可能已生效。插件检测到变化后会暂停，保留磁盘文件和上一次同步基线，等你手动重试。

Git 回退只影响纳入版本管理的文件。设备、任务、库参数和二进制工作副本不会跟着 ST 自动回退。若关闭自动同步或文件事件丢失，请在 Git 操作完成后点击 **立即同步**。

CLI 暂停时返回退出码 2，MCP 返回 `isError`。查看 `gitPause.reason`。只有在人工核对并同意 `gitPause.review` 中的全部路径后，才能将其中的 `token` 传给 `sync --review-token <token>` 或 `codesys_sync` 的 `reviewToken`。此参数不能跳过 Git 冲突和 PLC 保护。

## 使用侧栏

用 **切换工程** 选择工作副本。在 **工程对象** 里搜索或新建对象。右键文件夹可以直接在该目录新建，确认前能同时看到工程里的位置和本地文件路径。

### 跟着一次保存看双向同步

![保存后的变量声明正在同步到已打开的工作副本](docs/media/sync-workbench.png)

1. 在 `Main.st` 里把 `sampleCount` 从 12 改成 16，按保存。待同步时标识中心变黄，开始同步后，外围的菱面会依次亮起。
2. 连线上的光带表示 Bridge 仍在响应。同步结果看下方的文字。需要马上比较本地已保存的 ST 和 CODESYS 内存中的内容时，点 **立即同步**。
3. 切到 CODESYS，把 `delayMs` 从 250 改成 500，保存工程。开启自动同步后，修改会回到 VS Code。若 ST 编辑器里还有没保存的修改，先保存再继续。
4. 点 **编译并保存**，由 CODESYS 执行检查，没有错误时保存工作副本。“已过期”表示上次编译结果对应的是更早的工程状态。

### 从同步历史找到具体改动

![展开最近一条回读记录，在只读差异中查看 delayMs 的变化](docs/media/dual-rail-history.png)

1. 看 **同步历史** 的两条轨道。上方的图标对应两条轨道，左边是 VS Code，右边是 CODESYS。文件右侧的加减数字表示增删行数。侧栏较窄时展开记录即可查看。来源明确时，实心点表示修改来自哪一端，箭头指向接收端。
2. 悬停查看时间、同步类型、增删行数和基线标识。展开记录，再点文件名。图里这次差异只包含后来修改的 `delayMs`。
3. 拖动历史上方的分隔线调整高度，双击恢复默认比例。

同步历史从最近 60 个涉及源码目录的私有基线提交中提取 ST 变化。没保存的编辑、还没推进基线的冲突不会单独留下记录。自己的 Git 提交仍在 VS Code 源代码管理中查看。

新导入会补充 `/.codesys-anywhere/`、`/project/`、`.DS_Store`、`Thumbs.db` 忽略规则。已有标准工作区可用 **工具与设置 → 高级操作 → 在本地 Git 排除运行文件**，仅更新本地排除规则，已跟踪文件保持原样。已有忽略规则仍可能覆盖本地排除。通过 **显示或隐藏运行目录** 控制当前工作区的资源管理器。导入时仅在不存在 `.vscode` 目录时写入这个默认偏好。

## 状态与冲突处理

在左侧 **CODESYS Anywhere** 面板查看工程对象、同步和上次编译结果。Git 源代码管理面板仍管理自己的工作树。对象旁的 PENDING 表示有本地改动，包含未保存的编辑内容。保存源码后才能同步。

| 颜色 | 含义 |
| --- | --- |
| ⚪ 灰 | Bridge 心跳过期或尚未连接、尚未编译 |
| 🔵 青 | 正在连接、同步或编译 |
| 🟢 绿 | Bridge 在线、上次同步一致或编译无错误和警告 |
| 🟡 黄 | 待同步、编译结果过期或有警告 |
| 🟠 橙 | PLC 已登录或登录状态未知，写入暂停 |
| 🔴 红 | 中心灯断联、冲突、工程不匹配、同步或编译失败 |

Bridge 以心跳为准，默认有效期 8 秒，界面约每 2.5 秒刷新。OFFLINE 时仍可查看冲突和上次编译结果。SYNCED 比较本地和上次同步基线，保存后仍未更新时，先检查目标工程、Bridge 版本和未保存的编辑内容，再尝试手动同步。

1. 非重叠编辑自动合并。若出现 CONFLICT，点击对象或 **处理冲突**，选择 **打开合并编辑器**。原生三方编辑器默认左上为 CODESYS，右上为本地，下面为结果。布局取决于 VS Code 设置。内部合并命令不可用时，自动打开 CODESYS 与可编辑结果的双栏对比。
2. 逐段选择或编辑，检查完整结果并保存 `result.st`。**剩余 0 个冲突** 表示文本已合并，仍需在插件中应用。草稿保存在工作区的 `.codesys-anywhere/conflicts/`，关闭编辑器或保存草稿都不会提交结果。该目录含源码，按私有数据保管。
3. 只有一个可应用的草稿时，直接点侧栏主按钮，也可以在保存通知或冲突列表点 **应用合并结果** 并确认。两端内容变化时重新同步并复核。**保留 VS Code 版本** 和 **保留 CODESYS 版本** 会整份选用本地或 CODESYS 版本。删除冲突用 **比较两端版本** 核对，若 IDE 已删除对象，先将需要的本地文本另存到 src 外，再确认删除并按需重建对象。
4. 执行 **编译并保存** 验证并保存工程副本。

## 异常恢复和升级

| 现象 | 怎么处理 |
| --- | --- |
| Bridge 离线或没有对象树 | 检查 Windows 盘符映射、CODESYS 配置和依赖库，启动 Bridge 后使用 **连接工作区**。 |
| PLC 已登录或登录状态未知 | 先保留本地修改，确认活动应用已退出登录、在线接口可用后再重试。工具不提供 PLC 登录、下载、启停、在线修改或变量写入。 |
| 同步冲突 | 在冲突对比中核对本地和 IDE 内容，确认保留哪一版后再同步、编译。 |
| 工程不匹配或 Git 基线不一致 | 暂停写入，保留 `src/` 和工作副本。确认连接的是预期工程。基线不一致时，将已保存的工程导入新工作区，再对比并恢复未同步修改。 |
| 工作区忙 | 等另一个客户端完成。异常退出后检查 `.codesys-anywhere/operation.lock`，确认没有写入进程后才可清理遗留锁。 |
| 从旧版本升级 | 保存 IDE 中的待处理修改，停止旧进程，安装新版 VSIX 后重新启动 Bridge。手动启动时，先用 **工具与设置 → 高级操作 → 部署 Bridge…** 按原映射部署，再运行新启动器。保留已有 Git 和运行数据目录。 |

Bridge 通过共享文件队列通信，请使用可信的私有共享目录并限制写入权限。工作区中没有完整的 CODESYS 安装环境和全部外部依赖。

## 工程检查与诊断

打开 **工程检查 → 工程配置总览**，就能查看当前 IDE 读到的配置。想知道某个程序由谁调度，可以直接打开 **任务与程序调用**。选一个任务，看看它的周期、优先级、看门狗和调用列表。输入 `Main` 就能在当前分区筛选相关条目。

![示例任务的周期、看门狗和候选 ST 文件](docs/media/project-checks.png)

候选文件来自工作区对象映射，按程序名匹配。如果两个应用里都有 `Main`，这里会列出两个路径。请回到 CODESYS 核对所属应用，不能仅凭同名判断实际执行的是哪一个。

### 追踪一个变量

想知道谁给 `Ready` 赋了值？把光标放在变量名上，打开 **工程检查 → 变量追踪**，选 **上游来源**，点击 **追踪**。如果有同名变量，先选对应的声明。展开一行就能看到输入变量和分支条件，点 **打开源码** 可以跳到对应行。

![Ready 的赋值、输入变量和分支条件](docs/media/variable-trace.png)

要看修改会影响哪里，选 **下游影响**。只想找读写位置，选 **读写位置**。Bridge 离线时也能查。分析只读取已保存的 ST，未保存的修改不会出现在结果中。

### 对照库参数

在 CODESYS 中打开绑定的工作副本，确认 Bridge 在线。进入 **工程检查 → 库参数**，输入参数名或库名，点击 **读取参数**。下图中，同一版本的 `BusLib` 通过两条路径引用，`Channels` 分别为 8 和 2。插件保留两条记录，无法确认编译采用了哪个值时，请在 CODESYS 库管理器里逐条核对。

![同一版本的库通过不同路径引用时，Channels 的值分别为 8 和 2](docs/media/library-parameters.png)

### 其他检查入口

| 想了解什么 | 从哪里看 |
| --- | --- |
| 使用哪个编译器，有哪些工程定义？ | 打开 **工程**，查看 IDE 提供的版本和设置。 |
| 库占位符最终指向哪个版本？ | 打开 **库与依赖**。列表保留原始引用名（含 `#`）、命名空间和接口提供的版本，横线表示字段未返回。展开一行查看直接依赖。 |
| 通道挂在哪个设备下面？ | 沿着 **设备** 和 **总线与连接器** 中的路径核对。 |
| 这个地址对应哪个变量？ | 在 **I/O 映射** 中搜索变量或 IEC 地址，展开记录查看同路径的参数。 |
| 信息读全了吗？ | 查看采集时间、分区状态和读取问题。在 CODESYS 中修改配置后，重新打开报告。 |

MCP 可以只查关心的内容。例如给 `codesys_inspect_project` 传入 `{"section":"tasks","related":true,"query":"Main","limit":10}`。将返回的 `page.nextOffset` 用作下一页的 `offset`。每次调用都会重新读取快照。筛选结果为零只表示没有匹配项，是否为空要看分区读取状态。

在 CODESYS Anywhere 面板点“工程诊断”，或用 CLI 的 `diagnose` 和 MCP 的 `codesys_diagnose_project`。离线仅检查工作区与已有编译记录。连接匹配的 Bridge 后可核对直接库依赖、版本差异、未列出程序调用的任务、重复 IEC 地址与读取缺口。相同地址可能属于不同设备，需结合设备路径人工核对。诊断不会触发同步、编译或保存。

用 `messages` 读取 IDE 接口公开的消息。预编译消息与上次正式编译的结果可能不同，脚本输出也可能无法读取。没有读到消息不能证明编译通过。

用 **环境与兼容性** 查看连接和写入前提。**双端代码一致性** 按 GUID 对比已保存的 ST、IDE 文本和私有 Git 基线。源码一致不能证明设备配置或硬件行为正确。

| CLI 命令 | MCP 工具 |
| --- | --- |
| `diagnose` | `codesys_diagnose_project` |
| `messages` | `codesys_read_messages` |
| `capabilities` | `codesys_get_capabilities` |
| `integrity` | `codesys_check_integrity` |
| `inspect [分区]` | `codesys_inspect_project` |

CLI 路径见下文，可附加 `--workspace <工作区> --json`。分区包括工程 project、库引用 libraries、任务 tasks、设备 devices、总线连接器 buses、参数 parameters 和映射 io。可读取接口暴露的直接依赖与任务调用。参数值仅显示部分总线数字字段，不包含完整厂商配置和本机安装库清单。

仅 empty 表示确认暴露的集合为空。部分读取、失败或接口不可用时，查看 issues 和 manual，按提示在 CODESYS 中核对或手动修改，再重新读取。报告可能包含工程路径、库名和 I/O 信息，交给外部 AI 服务前请确认授权。

主要面板、菜单和报告跟随 VS Code 显示语言，未支持的语言回退英文。部分提示、技术字段和原生诊断保留原文。

## CLI 和 AI Agent

**只用智能体或脚本，可以跳过 VS Code。** 在运行客户端的电脑上安装 Git 和 Node.js 22 或更新版本。从 [Releases](https://github.com/FreakLu/codesys-anywhere/releases) 下载并解压 `codesys-anywhere-tools-*.zip`。如果还没有附件，在仓库根目录运行 `npm ci` 和 `npm run build`，进入 `packages/agent-tools/dist`。保持 `codesys-anywhere.cjs` 和 `bridge-bundle/` 相邻。无需 Docker。

先在解压后的工具目录运行 `node codesys-anywhere.cjs help`。能看到命令列表，就可以继续。工具目录存放程序，工作区存放工程，建议分开。省略 `--workspace` 时默认使用当前目录，脚本里请明确传入工作区路径。

### 从工作副本开始

以下示例在工具目录执行。将 `/work/Controller` 换成客户端看到的工作区绝对路径，在 Windows 本机可两处都用 `D:/Projects/Controller`。跨系统使用时，`--win-path` 指向同一目录在 Windows 的位置。先按上文配置共享目录。

新建独立目录，在里面创建 `project/` 并放入已保存的 **工程副本** `Controller.project`。CLI 不会替你复制原件。仅新工作区运行下面的初始化命令，已有工作区直接从状态检查开始。

```sh
node codesys-anywhere.cjs init --workspace "/work/Controller" --win-path "Z:/Controller" --project project/Controller.project --json
```

`init` 初始化 Git 并部署 Bridge。按[启动说明](#安装和启动-bridge)在 Windows 运行工作区里的启动脚本。Windows 本机或支持自动启动的 Parallels 也可以执行 `node codesys-anywhere.cjs launch-daemon --workspace "/work/Controller" --json`。只启动一次。

先执行第一行，确认 `data.bridgeOnline` 为 `true`，核对目标并保留两端未保存的修改。第二行会打开工作副本、首次导出或核对已有修改。单纯查看已连接的工程时，跳过第二行。

```sh
node codesys-anywhere.cjs status --workspace "/work/Controller" --json
node codesys-anywhere.cjs open project/Controller.project --workspace "/work/Controller" --json
node codesys-anywhere.cjs list --workspace "/work/Controller" --json
node codesys-anywhere.cjs inspect tasks --workspace "/work/Controller" --json
```

确认修改后再执行 `node codesys-anywhere.cjs sync --build --save --workspace "/work/Controller" --json`。脚本检查退出码和返回数据。0 表示命令执行成功，1 表示异常，2 表示排队、冲突或编译失败等未完成状态。查询成功也可能显示离线。

**如何确认连对了工程？** 对照 `status` 返回的 `data.workspaceRoot` 和 `data.config.windowsWorkspacePath`。Bridge 在线后再看 `data.heartbeat.projectOpen` 和 `data.heartbeat.openProjectPath`。只看到配置里的工程名，不能说明 IDE 已打开它。首次导出前，`list` 可能为空。

### 从一个变量查起

想知道谁在改一个输出，可以先查变量声明，再看哪些语句给它赋值。下面的示例用的是 `Main.st` 中的 `Enable`，请换成你的变量和相对于源码根目录的文件路径。前四条只读已保存的 ST，最后两条需要在 Windows CODESYS 中打开匹配的工程副本并运行新版 Bridge。

```sh
node codesys-anywhere.cjs variables --query Enable --workspace "/work/Controller" --json
node codesys-anywhere.cjs references --variable Enable --scope Main.st --workspace "/work/Controller" --json
node codesys-anywhere.cjs trace --variable Enable --scope Main.st --direction upstream --depth 3 --workspace "/work/Controller" --json
node codesys-anywhere.cjs source --file Main.st --start 12 --limit 8 --workspace "/work/Controller" --json
node codesys-anywhere.cjs libraries --query Motion --workspace "/work/Controller" --json
node codesys-anywhere.cjs parameters --query Channels --workspace "/work/Controller" --json
```

MCP 可以直接调用 `codesys_trace_signal`，例如 `{"variable":"Enable","scope":"Main.st","depth":3,"limit":10}`。看 `inputs` 找数值来源，看 `guards` 和 `conditions` 找联锁。用 `downstream` 反查影响范围。同名变量返回 `ambiguous` 时，用文件路径限定范围。新增查询用 `nextOffset` 翻页，默认每页 25 条，最多 100 条。重查时文件和 IDE 快照可能已变。

| 想查什么 | CLI | MCP |
|---|---|---|
| 变量、引用、信号链 | `variables` / `references` / `trace` | `codesys_search_variables` / `codesys_find_references` / `codesys_trace_signal` |
| 局部源码、调用链 | `source` / `calls --entry Main` | `codesys_read_source_range` / `codesys_get_call_chain` |
| 重复的 AT 地址、库源码中的参数表 | `addresses` / `defaults` | `codesys_analyze_addresses` / `codesys_get_parameter_declarations` |
| IDE 任务入口、I/O 映射 | `execution` / `io` | `codesys_analyze_execution` / `codesys_trace_io` |
| IDE 库引用路径及参数 | `libraries` / `parameters` | `codesys_get_library_tree` / `codesys_get_library_parameters` |
| CAN 调用、收发对比、ST 文件差异 | `can` / `frames --other /work/Rx` / `compare --other /work/Rx` | `codesys_analyze_can` / `codesys_compare_protocols` / `codesys_compare_projects` |
| 离线采样记录 | `history --file sample.csv` | `codesys_query_history` |

**库参数怎么看？** 更新已有工作区时，先妥善保存修改并退出旧 Bridge，再用新版插件的“部署 Bridge”更新脚本。独立工具可在确认已有配置和目录后用新版 `init --workspace "/work/Controller"` 重新部署内置脚本，保留原有路径设置。随后从 Windows 重启工作区 Bridge。逐层对照 `chain`、版本及 `referenceValue`。接口只提供名称时值为未知。另一个库源码工作区的 `defaults` 仅显示带 `parameterlist` 标记的声明。不能据此确认工程覆盖值或最终编译值。

#### 同一个库，为什么会读到两个通道数？

假设设备的第四个通道没有数据。先让智能体查库引用，再看接收逻辑。可以直接这样问：

> 用 `codesys_get_library_parameters` 查询 `Channels`，列出每条引用路径、版本和读到的值。再查接收变量在哪里赋值，以及哪些条件会跳过接收。

下面是虚构示例，两个引用的版本相同，配置却不同。

| 引用路径 | 版本 | Channels |
|---|---|---|
| 应用 → BusLib | 1.0 | 8 |
| 应用 → DeviceLib → BusLib | 1.0 | 2 |

MCP 和 CLI 都会在 `valueReview` 里列出差异，`references` 保留来源。可以据此回到 CODESYS 库管理器核对这两条路径。即使其中一个配置曾经跑通，也不能凭引用顺序、嵌套深度或现场经验断定这次编译用了哪个值。看到 `compiledValuesVerified: false` 时，最终值仍然未知。

如果 `coverage` 是 `partial`，先看 `issues`。深度查询最多读取 8 层、256 条引用和每条引用的 64 个参数，先读直接引用再逐层展开。遇到 `referencesTruncated` 或 `valueReviewTruncated` 时，缩小查询范围并按 `nextOffset` 查阅明细。翻页不能找回 Bridge 未读取的依赖。

**结果的边界**　追踪按根变量归并数组和成员，无法完整解析指针、别名、动态下标或外部库。任务顺序来自配置，不能确定本次扫描最后谁写了值。CAN 对比从当前发送端查到另一工作区的接收端，只识别常见命名参数、字面量 ID 和同文件显式位操作。整字节打包、不同总线及厂商函数需要人工核对。

将自备记录放在工作区 `.codesys-anywhere/evidence/`。支持表头为 `time,signal,value` 的简单无引号 CSV，以及 `(1.25) can0 123#00FF` 形式的经典 CAN 日志。文件上限 4 MiB。按文件顺序返回，空值保留为未知，数字时间差沿用原单位。仅在可信客户端查询，返回内容可能包含现场数据。

遇到冲突时先保留双方修改。CLI 的 `resolve` 必须明确指定 `--strategy accept-local` 或 `--strategy accept-remote`，会整份选用对应版本。要逐行合并，请使用 VS Code 的合并编辑器。

### 连接 MCP 客户端

在支持 stdio 的客户端配置中加入以下服务。按客户端要求调整外层字段。两个路径都要换成绝对路径，Windows 可用正斜杠。使用插件时，也可以在 **工具与设置 → 复制 MCP 配置** 获取配置。

```json
{
  "mcpServers": {
    "codesys": {
      "command": "node",
      "args": ["/tools/codesys-anywhere.cjs", "mcp", "--workspace", "/work/Controller"]
    }
  }
}
```

客户端会自行启动服务。手动在终端运行 `mcp` 时，它会等待标准输入，不显示交互菜单。若客户端找不到 `node`，在 Windows 运行 `where.exe node`，在 macOS 或 Linux 运行 `command -v node`，把返回的可执行文件绝对路径填到 `command`。Windows 的 JSON 路径可写成 `C:/Program Files/nodejs/node.exe`。

重启客户端，确认能列出 `codesys_status` 和 `codesys_inspect_project`。第一次可以这样问：

> 只读检查当前工程。先核对 Bridge 和工程名，列出周期任务调用的程序，标明哪些信息没有读到。不要同步、修改或保存。

服务也提供写入工具。需要只读访问时，在客户端限制可用工具并保留人工审批。共享源码或诊断前检查数据权限。另见 [Agent 使用说明](skills/codesys-anywhere/SKILL.md)。

MIT © FreakLu。Git 基线与原生 XML 调研参考了 [ArthurkaX/cds-text-sync](https://github.com/ArthurkaX/cds-text-sync)。详见 [许可证](LICENSE) 和 [第三方声明](THIRD_PARTY_NOTICES.md)。
