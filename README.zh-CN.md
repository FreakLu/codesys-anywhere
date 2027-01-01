<p align="center"><img src="assets/brand/app-icon-256.png" width="104" alt="CODESYS Anywhere"></p>

# CODESYS Anywhere

[English](README.md) · 简体中文

**打破 CODESYS 只能留在 Windows 传统界面里写代码的限制——让你在 macOS、Linux 或 Windows 的 VS Code 里用现代 Git 流程编写结构化文本程序（ST），并让 AI 智能体通过 MCP 真正读懂存量 PLC 工程。**

- [痛点与核心优势](#痛点与核心优势) · 跨平台协同、现代 Git 管理、AI 解析工程、离线安全边界
- [部署 MCP 与 Skill](#部署-mcp-与-skill) · 只需 AI Agent 能力？几行配置直接接入你手头的智能体
- [安装 VS Code 插件](#安装-vs-code-插件) · 可选，提供可视化同步、双轨历史、冲突合并与工程检查
- [核心能力与界面详解](#核心能力与界面详解) · 内核能力与 VS Code 界面说明
- [兼容性与安全边界](#兼容性与安全边界) · 三平台支持矩阵、跨系统共享目录与排错升级

![待同步、同步中、冲突、写入受限、离线和恢复同步后的历史差异](docs/media/sync-and-review.gif)

*图中工程与变量为演示效果。*

> **兼容性与安全速览**：支持 **Windows 本机**，以及 **macOS / Linux 通过虚拟机及共享文件夹**对接 Windows 上的 CODESYS；纯离线 ST 静态分析在三系统均可直接本地运行。0.9.0 新增在线只读监视，实体 PLC 接入仍处于实验阶段，尚未完成硬件验收。建议先使用工程副本试用。本项目由社区独立维护，与 CODESYS Group 无隶属关系。→ [查看完整兼容矩阵、版本限制与安全边界](#兼容性与安全边界)

---

## 痛点与核心优势

传统 CODESYS 工程长期绑定在 Windows 桌面 IDE 和单一二进制文件中，新成员接手或日常迭代往往卡在四个地方：

| 传统开发痛点 | CODESYS Anywhere |
| --- | --- |
| **只能在 Windows 跑重型 IDE**<br>macOS 和 Linux 工程师无法原生编辑，改几行 ST 也得切进虚拟机 | **三平台无缝编辑，编译仍使用原生环境**<br>CODESYS 依然运行在 Windows（本机或虚拟机）里负责编译与保存；通过私有共享文件夹 + Bridge（CODESYS Anywhere 的核心模块之一）桥接，macOS / Linux / Windows 都能愉快写 ST，保存即自动双向同步 |
| **二进制工程缺少现代 Git 版本管理**<br>原始 `.project`/`.library` 看不出行级改动，无法做清晰 Diff 与安全合并 | **基于 Git 的现代版本流，且不会污染业务分支**<br>将工程投射为干净的 `src/**/*.st`，用私有 Git 引用管理三方同步基线、双轨同步历史与行级只读 Diff，支持常规分支切换、回退、合并保护，完全不改动你的业务分支和提交历史 |
| **老工程像黑盒，AI Agent 也无从下手**<br>接手存量设备时，要手工翻找任务调度、联锁信号和嵌套库参数，极耗时 | **一套内核，同时驱动 AI（51 个 MCP 工具）与 VS Code 面板**<br>支持变量追踪、联锁分析、调用链、跨工程 CAN 对比，还能连上 IDE 核对任务、I/O 与多路径库参数差异 |
| **担心工具误操作设备** | **分开管理工程写回和在线读取**<br>在线或状态未知时暂停工程写回。Agent 只能在目标获准后发起免下载登录，不能下载、启动、写值或强制变量。 |

### 如何在你的系统下部署

CODESYS 默认只能在 Windows 运行，我们按不同操作系统提供对应的协作方式：

| 你的编辑端系统 | 日常编辑与 AI 离线分析 | 对接 Windows CODESYS（同步 / 编译 / 实时配置） |
| --- | --- | --- |
| **Windows** | 本机直接运行 | 本机直接启动 Bridge，使用本地文件夹，无需虚拟机 |
| **macOS** | 本机直接运行 | 配合 Parallels 等 Windows 虚拟机 + 双向共享文件夹，支持一键自动拉起 Bridge |
| **Linux** | 本机直接运行 | 配合 Windows 虚拟机或受限 SMB 共享目录，在 Windows 侧运行工作区启动脚本连接 |

---

## 快速安装

你可以按需**只装 MCP**（交给 AI 智能体使用），也可以**加上 VS Code 插件**获得完整的现代编辑与可视化检查体验。

### 部署 MCP 与 Skill

如果你只需要让 AI 智能体（如 Codex、Claude Code、Cursor、Antigravity 等）读写或排查 CODESYS 工程，完成下面一步即可直接开始：

1. 在运行 AI 客户端的电脑上准备好 **Git** 和 **Node.js 22+**，从 [Releases](https://github.com/FreakLu/codesys-anywhere/releases) 下载并解压 `codesys-anywhere-tools-*.zip`（保持 `codesys-anywhere.cjs` 与 `bridge-bundle/` 在同一目录，无需 VS Code，无需 Docker）。
2. 在支持 stdio 的 AI 客户端中加入如下 MCP 配置（替换为本机绝对路径，Windows 可用正斜杠），并将仓库内的 [Agent 使用说明](skills/codesys-anywhere/SKILL.md) 载入为 Agent Skill：

```json
{
  "mcpServers": {
    "codesys": {
      "command": "node",
      "args": ["/path/to/tools/codesys-anywhere.cjs", "mcp", "--workspace", "/path/to/workspace"]
    }
  }
}
```

重启客户端看到 `codesys_status` 等工具后即可直接向 AI 提问。工作区里已有导出的 `src/**/*.st` 时，**三系统均可直接离线分析**；需要导出 `.project`/`.library`、同步或真实编译时，在工作区执行一次 `init` 并启动 Windows 侧 Bridge 即可（命令见文末 [CLI 脚本与离线记录进阶](#cli-脚本与离线记录进阶)）。

> **只用 AI 能力到这里就可以开始了。** 如果你也打算安装下面的 VS Code 插件，推荐直接先装插件，再在侧栏点击 **工具与设置 → 复制 MCP 配置**，可免去单独下载工具包和设置路径的步骤。

### 安装 VS Code 插件

*（可选，如果你需要现代 ST 编辑器、版本管理、冲突合并和可视化检查面板）*

**前置准备**：编辑机安装桌面版 **VS Code ≥ 1.90** 与 **Git**（在 VS Code 终端运行 `git --version` 确认；Windows 可在 PowerShell 执行 `winget install --id Git.Git -e --source winget` 后重启终端与 VS Code）。如需 ST 语法高亮，可在扩展商店搜索 `@id:serhioromano.vscode-st` 安装 [Structured Text language Support](https://marketplace.visualstudio.com/items?itemName=serhioromano.vscode-st)（可选）。Windows 侧准备好带脚本引擎的 CODESYS V3.5 SP15（3.5.15.0）及工程依赖库/设备包。

**第 1 步 安装 VSIX**：从 [Releases](https://github.com/FreakLu/codesys-anywhere/releases) 下载 `codesys-anywhere-*.vsix`，在 VS Code 打开 **扩展 → … → 从 VSIX 安装…** 并选中该文件（安装包已内置 Bridge 脚本，无需 Node.js 或 Python）。安装后活动栏会出现 **CODESYS Anywhere** 图标（若未显示，在命令面板运行 **CODESYS Anywhere: 开始使用**）。

**第 2 步 导入工程副本**：打开空窗口或本地文件夹，点击活动栏图标，按欢迎页引导创建或打开工作区（原文件保持不动，插件自动生成独立工作副本、初始化本地 Git 并部署 Bridge）：

| 欢迎页入口 | 适用情况 |
| --- | --- |
| **导入 CODESYS 工程** | 先在 CODESYS 保存并关闭原件，再选择 VS Code 可访问的 `.project` 或 `.library` |
| **从模板开始** | 以已保存的工程或库为模板，创建独立副本 |
| **尚未创建工程** | 先在 Windows CODESYS 新建工程、选定控制器和 ST，保存关闭后回 VS Code 选择 |
| **打开已有工作区** | 选择包含 `.codesys-anywhere` 的工作区根目录，保留本地修改与同步基线 |

*跨系统提示*：在 macOS 或 Linux 上导入时，按向导提示确认新工作区在 Windows 中看到的盘符或共享路径（例如将宿主 `Projects/MyController` 映射为 `Z:\MyController`；详细映射规则见[跨系统共享目录配置](#跨系统共享目录配置)）。

**第 3 步 连接并开始使用**：
- **Windows 本机 / macOS + Parallels**：点击侧栏主按钮 **打开 CODESYS 工程**（或在导入确认时直接点 **创建并在 CODESYS 中打开**）。Bridge 离线时默认以交互模式自动拉起 CODESYS，处理完 Windows 侧设备/缺库弹窗后即自动导出 ST。
- **Linux 或其他虚拟机**：在 Windows 运行工作区下的 `.codesys-anywhere\bridge\start_codesys_daemon.bat`，然后回到 VS Code 点击 **连接工作区**。

> **第一次连接可能需要等待一下。** CODESYS 需要先启动、打开工程，再导出 ST 文件。这段时间侧栏里的工程对象可能还是空的，点一次就好。如果等了很久仍然没有变化，切到 Windows 看看 CODESYS 有没有弹出设备或库的提示框。

<details>
<summary>展开：从 GitHub 源码构建 VSIX / 手动启动 Bridge 的其他方式</summary>

#### 从源码构建 VSIX

可使用 Git、Node.js 22+ 和 npm 从仓库根目录构建（源码 ZIP 不能直接安装）：

```sh
git clone https://github.com/FreakLu/codesys-anywhere.git
cd codesys-anywhere
npm ci
npm run build
npm run package:vsix
```

构建完成后，仓库根目录会生成 `codesys-anywhere-*.vsix`，按上述步骤安装即可。

#### Bridge 其他启动方式

- **工作副本已在 CODESYS 中打开，但 Bridge 离线**：在 CODESYS 菜单选择 **工具 → 脚本 → 执行脚本文件**，选中工作区下的 `.codesys-anywhere\bridge\codesys_anywhere_daemon.py`（若隐藏目录不可见，在文件名框粘贴完整 Windows 路径），再回到 VS Code 连接工作区。
- **CODESYS 后台无界面模式（支持不打开 CODESYS 软件窗口） / 手动复制路径**：可在侧栏 **工具与设置 → 高级操作** 中使用 **启动 Bridge**（支持后台模式）、**复制 Windows 启动脚本路径** 或 **部署 Bridge…**。
- **注意事项**：单独双击 CODESYS 桌面快捷方式不会启动工作区 Bridge；每个工作区只保持运行一个 Bridge，不同独立工程建议分别建立自己的工作区。

</details>

---

## 核心能力与界面详解

下面先简略列出底层 Core 与 MCP 提供的能力边界，再结合 VS Code 工作台界面详细介绍日常开发与排障工作流（同时装了插件和 MCP 的用户可以将界面操作与 AI 提问无缝配合）。

### 内核与 MCP 底座概览

VS Code 插件、独立 CLI 与 MCP Server 共享同一套 `@codesys-anywhere/core` 引擎与 Windows Bridge，提供四类核心能力：

1. **双端工程同步与真实编译**：自动打开/切换 `.project` 或 `.library`、三方合并双向同步 ST、增删 POU/DUT/GVL/Action、Git 冲突与对象增删同步保护、调用真实 CODESYS 编译器或库检查并将错误精准映射到 `.st` 行号。
2. **离线 ST 静态分析与跨工程比对**（无需开 Windows）：按变量名/作用域搜声明和读写引用、追踪上下游信号链（区分数据来源 `inputs` 与联锁条件 `guards`/`conditions`）、查静态调用链与重复 `AT` 地址、分析 CAN 调用并对比两个工作区的 ST 差异与 CAN 收发帧。
3. **实时 IDE 配置与多层库参数读取**：只读采集工程属性、任务调度、设备与连接器、I/O 映射、IDE 预编译/编译消息，以及按层展开的嵌套库依赖树与同名库多路径参数值差异。
4. **离线现场记录读取**：查询工作区 `.codesys-anywhere/evidence/` 下自备的 CSV 采样或经典 `candump` 日志。

接入 MCP 后，你可以直接这样向 AI 提问（首次建议先做只读检查）：

> 只读检查当前工程。先核对 Bridge 和工程名，列出周期任务调用的程序，标明哪些信息没有读到。不要同步、修改或保存。

> 用 `codesys_get_library_parameters` 查询 `Channels`，列出每条引用路径、版本和读到的值。再查接收变量在哪里赋值，以及哪些条件会跳过接收。

<details>
<summary>展开：全部 51 个 MCP 工具与对应 CLI 命令速查表</summary>

| 类别 | 用途 | MCP 工具 | 对应 CLI 命令 |
| --- | --- | --- | --- |
| **工程与状态** | 状态心跳、初始化、拉起 Bridge、切换工程 | `codesys_status` / `codesys_init_workspace` / `codesys_launch_daemon` / `codesys_open_project` | `status` / `init` / `launch-daemon` / `open` |
| **对象与编辑** | 列出对象、读取对象、新建/删除 ST 对象 | `codesys_list_objects` / `codesys_read_object` / `codesys_create_object` / `codesys_delete_object` | `list` / `read` / `create` / `delete` |
| **同步与编译** | 三方同步（支持对象审核 `reviewToken`）、编译检查、冲突解决、保存副本 | `codesys_sync` / `codesys_build` / `codesys_resolve_conflict` / `codesys_save_project` | `sync` / `build` / `resolve` / `save` |
| **配置与诊断** | 分区配置快照、综合诊断、IDE 消息、环境能力、双端一致性 | `codesys_inspect_project` / `codesys_diagnose_project` / `codesys_read_messages` / `codesys_get_capabilities` / `codesys_check_integrity` | `inspect` / `diagnose` / `messages` / `capabilities` / `integrity` |
| **ST 信号追踪** | 变量声明、候选引用、上下游信号与联锁追踪 | `codesys_search_variables` / `codesys_find_references` / `codesys_trace_signal` | `variables` / `references` / `trace` |
| **源码与调用** | 局部行读取、静态调用链、重复 `AT` 地址 | `codesys_read_source_range` / `codesys_get_call_chain` / `codesys_analyze_addresses` | `source` / `calls` / `addresses` |
| **任务与 I/O 关联** | IDE 任务调度关联调用链、I/O 映射关联变量与地址 | `codesys_analyze_execution` / `codesys_trace_io` | `execution` / `io` |
| **库依赖与参数** | 嵌套库依赖树、多路径库参数差异、库源码 `parameterlist` 默认值 | `codesys_get_library_tree` / `codesys_get_library_parameters` / `codesys_get_parameter_declarations` | `libraries` / `parameters` / `defaults` |
| **跨工程与 CAN** | 跨工作区 ST 对比、CAN 调用候选、跨工程 CAN 收发帧对比 | `codesys_compare_projects` / `codesys_analyze_can` / `codesys_compare_protocols` | `compare` / `can` / `frames` |
| **离线证据** | 读取 `.codesys-anywhere/evidence/` 下的 CSV 或经典 CAN 日志 | `codesys_query_history` | `history` |
| **Bridge** | 检查或升级工作区副本 | `codesys_bridge_status` / `codesys_upgrade_bridge` | `bridge-status` / `upgrade-bridge` |
| **在线访问** | 状态、申请、登录、登出、撤销 | `codesys_online_status` / `codesys_online_request` / `codesys_online_login` / `codesys_online_logout` / `codesys_online_revoke` | `online-status` / `online-request` / `online-login` / `online-logout` / `online-revoke` |
| **变量监视** | 搜索、快照、采样和历史 | `codesys_watch_signals` / `codesys_watch_snapshot` / `codesys_watch_sample` / `codesys_watch_history` | `watch-signals` / `watch-snapshot` / `watch-sample` / `watch-history` |
| **采样任务** | 进度、结果、取消和诊断 | `codesys_watch_progress` / `codesys_watch_result` / `codesys_watch_cancel` / `codesys_watch_diagnose` | `watch-progress` / `watch-result` / `watch-cancel` / `watch-diagnose` |
| **采样文件** | 回放文件与离线数据统计 | `codesys_read_watch_capture` / `codesys_summarize_samples` | `read-watch-capture` / `summarize-samples` |
| **兼容仿真入口** | IDE 单次选取或示例采样 | `codesys_capture_project` / `codesys_capture_simulation` | `capture-project` / `capture-simulation` |

*安全提示*：MCP 服务同时包含写入工具；如需只读模式，请在 AI 客户端限制可用工具并开启人工确认，发送源码或诊断给外部模型前请先核对数据授权。

</details>

### 双向同步、状态与编译闭环

在 VS Code 侧栏顶部可以随时切换工程、新建/搜索 **工程对象**（右键文件夹可在该目录直接新建并预览双端路径），并实时观察 VS Code 与 CODESYS 的连接和同步状态。

![保存后的变量声明正在同步到已打开的工作副本](docs/media/sync-workbench.png)

**日常编辑**：

1. **VS Code 改代码 → 自动推到 CODESYS**：保存 `src/**/*.st` 后默认等待 300 ms 发起同步。待同步时菱面中心变黄，同步过程中外围七个菱面依次点亮；连线上的光带表示 Bridge 心跳正常。CODESYS 标题栏出现星号表示工作副本尚未落盘。
2. **CODESYS 改代码 → 自动拉回 VS Code**：在 CODESYS 按 **Ctrl+S** 保存工作副本，开启「保存时自动同步」后插件约每 2.5 秒轮询同步回本地（若 VS Code 有未保存的 ST 缓冲会自动等待；需要立即比对 IDE 内存时可点 **立即同步**）。
3. **离线也能继续写**：首次导出后可关闭 Windows 在本地离线修改；若只开了 CODESYS 退出前记得保存副本。两端再次可用时点击 **连接工作区** 自动同步。
4. **编译并保存**：点击侧栏主按钮 **编译并保存**，调用 CODESYS 重建应用或检查库对象，将错误和警告直接映射到 VS Code **问题（Problems）** 面板。**默认关闭自动编译与自动保存二进制**，仅在无冲突且编译零错误时保存工作副本（也可以在「工具与设置 → 高级操作」中单独执行 **仅编译** 或 **保存工程**）。

| 状态颜色 | 含义 |
| --- | --- |
| ⚪ 灰 | Bridge 心跳过期（默认 8 秒）、尚未连接或尚未编译 |
| 🔵 青 | 正在连接、同步或编译 |
| 🟢 绿 | Bridge 在线、上次同步一致或编译无错误和警告 |
| 🟡 黄 | 有待同步改动（含未保存缓冲）、等待 Git / 待审核对象变更、编译结果已过期或存在警告 |
| 🟠 橙 | PLC 已登录、登录状态未知或版本只读，写入已暂停 |
| 🔴 红 | 中心灯断联、同步冲突、Git 冲突/写入中断暂停、目标工程不匹配、同步或编译失败 |

*AI 智能体协同*：用 AI 改完 ST 后，你也可以直接在侧栏点 **立即同步** 或 **编译并保存** 验收；或者授权 AI 直接调用 `codesys_sync` / `codesys_build` 完成编译修复闭环，再由你确认是否保存二进制副本。

### 双轨同步历史与三方冲突合并

**同步历史** 面板默认展开，记录最近 60 次涉及源码目录的私有基线提交，让每一次跨编辑器改动都可追溯（拖动历史上方的分隔线可调节高度，双击恢复默认比例）。

![展开最近一条回读记录，在只读差异中查看 delayMs 的变化](docs/media/dual-rail-history.png)

- **一眼看清谁改了什么**：左轨是 **VS Code**，右轨是 **CODESYS**；实心点标明改动来源端，箭头指向接收端，右侧显示增删行数（侧栏较窄时展开条目可见）。点击任意文件名即可打开只读 Diff，只聚焦该次同步的变化。
- **非重叠修改自动合并，重叠冲突安全三方解决**：
  1. 出现 `CONFLICT` 时点击对象或 **处理冲突 → 打开合并编辑器**（默认打开 VS Code 原生三方合并编辑器，左上为 CODESYS、右上为本地、下方为合并结果；不可用时自动回退双栏对比）。
  2. 逐段选择或手动编辑后保存 `result.st` 草稿（草稿暂存在 `.codesys-anywhere/conflicts/`，**关闭或保存草稿不会直接提交**，请按私有源码妥善保管该目录）。
  3. 确认合并无误后，点击侧栏主按钮、提示通知或冲突列表中的 **应用合并结果** 并二次确认；也可以整份选择 **保留 VS Code 版本** 或 **保留 CODESYS 版本**（删除冲突可先点 **比较两端版本** 备份所需代码再确认）。最后运行 **编译并保存** 验证落盘。

*CLI 提示*：在命令行中执行 `resolve` 必须显式指定 `--strategy accept-local` 或 `--strategy accept-remote`（整份替换）；需要逐行合并时请在 VS Code 合并编辑器中操作。

### 工程检查与深度分析

在侧栏展开 **工程检查**，可以不切进 CODESYS 界面就查看当前工程的只读配置、追踪变量信号并对照多路径库参数；所有底层数据与 MCP 工具同源，方便「AI 先筛查线索 → 工程师在面板和代码里核对」。

#### 工程配置总览与一键诊断

![示例任务的周期、看门狗和候选 ST 文件](docs/media/project-checks.png)

| 你想确认什么 | 在「工程检查」哪里看 |
| --- | --- |
| 编译器版本与工程宏定义 | **工程配置总览 → 工程** |
| 某个程序由哪个周期任务调度 | **任务与程序调用**（展示周期、优先级、看门狗、调用列表及按名匹配的候选 ST 文件；重名应用需回 CODESYS 核对完整路径） |
| 库占位符实际指向哪个版本 | **库与依赖**（保留原始占位符 `#`、命名空间、版本及展开后的直接依赖） |
| 通道挂在哪个设备、地址对应哪个变量 | **设备与连接器**、**I/O 映射**（支持搜索变量或 IEC 地址并展开同路径参数） |
| 工程整体风险与双端代码是否一致 | **工程诊断**（检查重复 IEC 地址、版本差异、无调用任务与读取缺口，不触发同步/编译）、**双端代码一致性**、**环境与兼容性** |

#### 追踪一个变量（支持离线）

想知道谁给 `Ready` 赋了值，或某个改动会影响哪里？把光标放在变量名上，打开 **工程检查 → 变量追踪**，选择 **上游来源**（或 **下游影响** / **读写位置**），点击 **追踪**。如果有同名变量，先点击对应声明缩小范围；展开任意结果行即可看到输入变量（`Inputs`）、分支条件（`Conditions`）和此前分支，点 **打开源码** 可直接跳到对应 ST 行。

![Ready 的赋值、输入变量和分支条件](docs/media/variable-trace.png)

**Bridge 离线时也能直接查**（仅读取已保存的 ST，未保存的编辑器修改不会出现在结果中）。同样可以直接让 AI 调用 `codesys_trace_signal` / `codesys_find_references` 做更深层的批量联锁排查或结合 CAN 帧对比。

#### 对照多路径库参数

在 CODESYS 中打开绑定的工作副本并确认 Bridge 在线，进入 **工程检查 → 库参数**，输入参数名或库名后点击 **读取参数**。

![同一版本的库通过不同路径引用时，Channels 的值分别为 8 和 2](docs/media/library-parameters.png)

**典型场景：同一个库，为什么读到两个通道数？**

如上图所示，同一版本的 `BusLib`（`1.0`）通过工程直接引用和经由 `DeviceLib` 嵌套依赖两条路径被同时引入，`Channels` 分别为 `8` 和 `2`：

| 引用路径 | 库版本 | `Channels` 参数值 |
| --- | --- | --- |
| 应用 → `BusLib` | 1.0 | `8` |
| 应用 → `DeviceLib` → `BusLib` | 1.0 | `2` |

插件界面与 MCP（`codesys_get_library_parameters`）都会完整保留全部引用路径与差异提示（MCP 返回 `valueReview` 与 `compiledValuesVerified: false`）。**工具不会按引用顺序、嵌套深度或历史现场经验替你猜测最终编译生效值**，方便你回到 CODESYS 库管理器精准核对。

- **分析边界**：
  - 嵌套库遍历先读直接引用再按层展开，单次上限为 **8 层、256 条引用、每条引用 64 个参数**；若 `coverage` 为 `partial` 或出现截断标记，请查看 `issues` 并缩小查询范围翻页。
  - 静态追踪按根变量归并数组和成员，指针、别名、动态下标和外部闭源库可能导致追踪中断，无法替代实际扫描周期执行证据；CAN 帧对比仅识别常见命名参数、字面量 ID 与同文件显式位操作，整字节打包与厂商专有函数需人工核对。

---

## 工作区结构与 Git 隔离

导入向导或 `init` 命令会在选定目录建立标准工作区（VS Code 请始终打开**工作区根目录**，而不是 `src/` 或 `project/`）：

```text
Controller-workspace/
├── project/Controller.project       CODESYS 实际打开和保存的工作副本
├── src/                             首次连接后导出的可编辑 ST 源码
├── .codesys-anywhere/
│   ├── original/                    初次导入原始备份（独立于滚动备份）
│   ├── bridge/                      Windows Bridge 脚本与启动器
│   ├── backups/                     每次保存产生的滚动备份
│   └── …                            配置、对象映射、状态、冲突草稿与通信队列
├── .git/                            你的本地 Git 历史 + 私有同步基线
└── .gitignore
```

- **不干扰你的 Git 工作流**：三方同步基线全部存放在私有引用 `refs/codesys-anywhere/base`（使用临时索引操作），绝不移动 `HEAD`、不修改 `.git/index`，也不会在你的业务分支产生额外提交。你自己的功能提交照常在 VS Code 源代码管理或终端里完成。
- **自动隔离运行数据**：新导入默认向 `.gitignore` 补充 `/.codesys-anywhere/`、`/project/`、`.DS_Store` 和 `Thumbs.db`（老工作区可在 **工具与设置 → 高级操作 → 在本地 Git 排除运行文件** 一键写入本地排除规则，不动已跟踪文件；可通过 **显示或隐藏运行目录** 控制资源管理器显示）。工具不会自动配置远程仓库；ST 源码仍可能包含商业机密，推送或分享给外部 AI 前请先审查。

### 切换分支、回退与合并保护

你可以照常使用 VS Code 源代码管理或 Git 命令行。切换分支、检出历史提交或执行 `revert` 后，只要是已有对象的普通 ST 变化，在开启自动同步且连接到正确工作副本时，插件会在文件事件稳定后重新比较两端。**注意：检出旧代码也会同步改变当前打开的 IDE 内存**；只想查阅历史版本时，请使用 Git 差异视图。

- **Git 冲突期间自动等待**：遇到合并或变基冲突时，插件暂停同步并引导前往源代码管理处理。解决、保存、暂存并完成合并/继续变基后，若 CODESYS 端没有独立修改，合并结果会直接同步到 IDE，无需二次处理；只有工程端也改了同一段且无法自动合并时，才会进入双端冲突处理。若检测到私有同步基线残留冲突标记（`baseline`），也会暂停并提示核对 ST 后手动同步以修复基线。
- **对象增删先审后同步**：切分支或合并引起 ST 对象新增、删除或重命名时，插件暂停自动写入，主按钮变为 **查看对象变更**。核对当前分支与路径后点击 **应用并同步** 才会生效（重命名可能删除旧对象并重建新对象，导致对象标识改变；审核期间若工作区再发生变化需重新检查）。
- **写入途中切换分支保护**：如果在向 IDE 写入期间切换了分支，插件在回读检测到变化后会立即暂停，保留磁盘文件和上一次同步基线，避免误写回磁盘。此时已经发出的 IDE 请求可能已生效，请先在 **工程检查** 核对双端内容后再手动重试。
- **Git 回退范围说明**：Git 只影响纳入版本管理的文件，设备、任务、库参数和二进制工作副本不会跟着 ST 自动回退。若关闭了自动同步或文件事件丢失，请在 Git 操作完成后点击 **立即同步**。
- **CLI / MCP 暂停机制**：遇到上述保护时，CLI 返回退出码 `2`，MCP 返回 `isError` 并在 `gitPause.reason` 说明原因。只有在人工核对并同意 `gitPause.review` 中的全部路径后，才能将其中的 `token` 传给 `sync --review-token <token>` 或 `codesys_sync` 的 `reviewToken`；该参数不能跳过 Git 冲突或 PLC 保护。

---

## 兼容性与安全边界

### 平台与功能支持矩阵

| 平台 | 离线 ST 静态分析（CLI / MCP） | VS Code 扩展 + 实时 Bridge 双向同步/编译 | 一键自动拉起 Windows Bridge | 当前实测状态 |
| --- | --- | --- | --- | --- |
| **Windows 11（ARM64 / 本机）** | ✅ 原生支持 | ✅ 已实机验证（共享工作区） | ✅ 支持 | SP15 双向保存、冲突合并、历史 Diff、任务读取已验证；本地盘全新导入与 x64 仍建议先用副本复核 |
| **macOS + Parallels Windows** | ✅ 原生支持 | ✅ 已实机验证 | ✅ 支持（需可发现虚拟机与 `.bat` 关联） | SP15 双向同步、Git 分支/冲突保护、自动拉起 Bridge、嵌套库参数差异实机验证通过 |
| **Linux（ARM64 / x64）** | ✅ 原生支持 | ⏳ 离线与模拟器测试通过 | 手动在 Windows 启动 `.bat` | Linux ARM64 已通过构建、模拟器同步与打包测试 |

### CODESYS 版本策略

- **写回开放范围**：目前仅对识别为 **CODESYS V3.5 SP15（3.5.15.0）** 的安装实例及内置模拟器开放写回；其他版本按**只读方式**评估。
- **依赖说明**：导入向导仅复制选中的 `.project` 或 `.library` 文件；归档文件（`.projectarchive`）请先在 CODESYS 中还原，设备描述包、依赖库与外部资源需在 Windows CODESYS 环境中预先备好。
- **配置只读**：工程配置检查、诊断与库参数查询均为只读快照，修改设备/任务/库参数后需回到 CODESYS 完成并重新读取；仅状态为 `empty` 时代表已确认暴露集合为空，出现 `partial` / `error` / `unavailable` 请查看 `issues` 与 `manual` 提示。

### 跨系统共享目录配置

- **Windows 本机**：直接使用普通本地文件夹。
- **macOS / Linux + 虚拟机**：在虚拟机共享文件夹设置中添加**专用双向读写目录**（切勿把整个用户主目录共享出去）；若虚拟机无共享文件夹，可在 Windows 资源管理器将受限私有 SMB 共享映射为网络驱动器，仅授权可信账户。
- **路径映射示例**：若宿主机 `Projects` 映射到 Windows 的 `Z:\`，则 `Projects/MyController` 对应的 Windows 路径为 `Z:\MyController`。填给向导或 `--win-path` 的必须是**工作区根目录**（不要填到 `src` 或 `.project` 文件）。
- **验证建议**：配置后在两端新建/修改同一空白文件确认双向可读写；同一工作区同一时间只运行一个同步客户端。

### 0.9.0 在线监视和访问范围

1. 在交互式 Windows CODESYS 中打开工作区绑定的已保存工程，启动新版 Bridge。首次使用可从 VS Code 选择「管理在线只读访问」，也可直接用 MCP 的 `codesys_online_status` 和 `codesys_online_request`。独立 MCP 无需打开 VS Code。由操作员在 CODESYS 核对工程、应用和网关地址后确认一次。请求立即返回，稍后再次查询状态。
2. 相同 Windows 用户、工作区、工程、应用、设备、路由和 IDE 版本可复用授权。授权保存在 Windows 用户的本地配置目录，适用于能访问该工作区队列的可信客户端。不要向不可信用户共享队列。网关和地址无法唯一证明硬件身份，更换控制器前请撤销并重新核对。设备自身仍可能要求身份验证。
3. 已登录时优先复用人工会话。需要登录时调用 `codesys_online_login`，仅使用 [Keep](https://content.helpme-codesys.com/en/ScriptingEngine/ScriptOnline.html)，不下载、不在线修改、不启动。仅在 `readable` 为真时使用 `codesys_watch_signals` 查找实例路径，再用 `codesys_watch_snapshot` 读取。遇到 STOP、程序不一致、目标变化或接口缺失时请在 IDE 核对。重新保存或切换工程后可能需要重载 Bridge。
4. `codesys_watch_diagnose` 接受 1–8 个用逗号分隔的变量名。采样 1–1800 秒，超过 30 秒立即返回任务编号。用 `codesys_watch_progress` 查询进度，`codesys_watch_result` 读取中间或最终结果。仅用登录返回的 `lease` 登出自己创建的会话，不要将它写入报告。撤销授权与登出相互独立。
5. VS Code 的 Watch 和行内值使用同一读取通道。默认共享活动监视历史，自动保存每次监视最近 30 分钟的 JSON 录像到 `.codesys-anywhere/evidence/`，可离线回放和导出 CSV。在用户设置里分别关闭 `codesysAnywhere.shareWatchHistory` 和 `codesysAnywhere.autoSaveWatchRecordings`。它们不撤销独立采样授权，也不会删除已有文件。请保护包含运行数据的工作区。

- **仅限仿真的独立操作**。VS Code 的仿真登录命令可运行仿真，下载选项会替换仿真程序。实体目标不提供这两个操作。
- **在线自动锁写**：检测到活动应用处于 PLC 在线登录状态或登录状态未知时，拒绝一切 IDE 写回并将本地修改安全排队在磁盘。
- **兼容性**。SP15 仿真已进行人工测试。实体目标和其他版本仍待验证。3.5.10 至 3.5.22 仅为能力检测范围，需要可用的会话、监视和[程序一致性接口](https://content.helpme-codesys.com/en/ScriptingEngine/ScriptApplication.html)。上方平台表描述的是工程工作流。

---

## 故障排查与升级

### 常见问题速查

| 现象 | 处理方式 |
| --- | --- |
| **Git 报 `dubious ownership`**（常见于跨系统共享盘） | 在 Windows 工作区终端执行 `git status`，核对网络路径和属主无误后，**仅针对该可信仓库**运行 Git 提示的精确 `safe.directory` 命令（保留原样斜杠与 `%(prefix)`，不要用 `*` 通配符）。再次确认 `git status` 正常，同步历史会自动重试，必要时执行 **Developer: Reload Window**。 |
| **Bridge 离线或对象树为空** | 检查 Windows 共享盘映射是否断开、CODESYS 是否卡在缺库/设备弹窗；重新启动工作区 Bridge 后点击 **连接工作区**。 |
| **提示 PLC 已登录或状态未知** | 先保持本地编辑；在 CODESYS 确认活动应用已退出登录且在线状态接口可用后再同步。 |
| **目标工程不匹配或基线不一致** | 立即暂停写入，保留 `src/` 与工作副本，核对 Windows 打开的是否为当前工作区的副本。若基线异常，将已保存的二进制副本重新导入新工作区后再对比合入本地修改。 |
| **工作区忙 / 残留锁** | 等待另一个客户端完成；若确认前序进程已异常崩溃且无任何写入进程，再检查清理 `.codesys-anywhere/operation.lock`。 |
| **MCP 客户端找不到 `node`** | Windows 运行 `where.exe node`，macOS/Linux 运行 `command -v node`，将返回的绝对路径填入 MCP 配置的 `command`（如 `C:/Program Files/nodejs/node.exe`）。直接终端运行 `mcp` 子命令无菜单、等待 stdio 输入属正常现象。 |

### 从旧版本升级并刷新 Bridge

升级到新版插件或独立工具包（例如升级至 **0.7.1** 以使用变量追踪、多路径库参数面板和 Git 同步保护）时，**只需保留原有工作区、Git 历史和元数据目录**，按以下顺序操作：

1. 在 CODESYS 中保存待处理修改，退出旧版 Bridge 进程（关闭对应的 CODESYS 窗口）。
2. 安装新版 VSIX（或替换解压后的独立工具包目录）。
3. 刷新工作区内的 Bridge 脚本：
   - **VS Code 用户**：在侧栏点击 **工具与设置 → 高级操作 → 部署 Bridge…**，沿用原有路径映射确认部署；
   - **独立 CLI 用户**：核对已有配置后，不改路径覆盖参数运行 `node codesys-anywhere.cjs init --workspace "/work/Controller" --json` 刷新内置脚本。
4. 重新启动 Windows 侧 Bridge 并连接工作区。

### CLI 脚本与离线记录进阶

<details>
<summary>展开：纯 CLI 脚本完整工作流与离线证据目录格式</summary>

#### 1. 初始化并连接工作副本

独立 CLI 不会自动复制原件。请先新建工作区目录并在 `project/` 下放入已保存的工程副本，然后在解压后的工具目录执行（省略 `--workspace` 时默认当前目录，脚本中建议始终显式传入）：

```sh
# 首次初始化工作区并部署 Bridge（Windows 本机两处路径填相同即可）
node codesys-anywhere.cjs init --workspace "/work/Controller" --win-path "Z:/Controller" --project project/Controller.project --json

# Windows 本机或 Parallels 可直接拉起 Bridge（只启动一次；其他环境手动运行 .bat）
node codesys-anywhere.cjs launch-daemon --workspace "/work/Controller" --json

# 核对 data.bridgeOnline、data.heartbeat.projectOpen 与 openProjectPath
node codesys-anywhere.cjs status --workspace "/work/Controller" --json

# 打开副本并首次导出或对账（只读检查已连接工程时可跳过）
node codesys-anywhere.cjs open project/Controller.project --workspace "/work/Controller" --json
node codesys-anywhere.cjs list --workspace "/work/Controller" --json
node codesys-anywhere.cjs inspect tasks --workspace "/work/Controller" --json

# 确认改动后执行同步、编译并在零错误时保存副本（遇到对象增删审核暂停时，人工核对后再附 --review-token <token>）
node codesys-anywhere.cjs sync --build --save --workspace "/work/Controller" --json
```

**CLI 退出码**：`0` 表示执行成功；`1` 表示参数或运行异常；`2` 表示存在未完成结果（如修改排队、冲突、Git 保护暂停或编译失败，需结合 JSON 返回体判断）。

#### 2. 离线变量追踪与实时库参数排查示例

前四条仅读取本地已保存 ST，后两条需连接运行新版 Bridge 的 Windows CODESYS：

```sh
node codesys-anywhere.cjs variables --query Enable --workspace "/work/Controller" --json
node codesys-anywhere.cjs references --variable Enable --scope Main.st --workspace "/work/Controller" --json
node codesys-anywhere.cjs trace --variable Enable --scope Main.st --direction upstream --depth 3 --workspace "/work/Controller" --json
node codesys-anywhere.cjs source --file Main.st --start 12 --limit 8 --workspace "/work/Controller" --json
node codesys-anywhere.cjs libraries --query Motion --workspace "/work/Controller" --json
node codesys-anywhere.cjs parameters --query Channels --workspace "/work/Controller" --json
```

翻页统一使用返回的 `nextOffset` 传入 `--offset`（默认每页 25 条，最多 100 条；重查时文件或 IDE 快照可能已变化）。

#### 3. 离线证据目录规范（`history` / `codesys_query_history`）

将自备采样记录放入工作区 `.codesys-anywhere/evidence/`，单文件上限 **4 MiB**：
- 无引号 CSV：表头为 `time,signal,value`；
- 经典 CAN 日志：形如 `(1.25) can0 123#00FF`。

结果按原文件行顺序返回，空采样保留为未知（不按 0 处理），数值时间差沿用原单位。现场数据可能涉密，请在可信客户端内查询。

</details>

---

### 多语言与开源许可

- **界面语言**：VS Code 侧栏、菜单和检查报告自动跟随 VS Code 显示语言（当前内置简体中文与英文，未支持语言回退英文；部分底层技术字段与原生编译器诊断保留原文）。
- **许可证与致谢**：MIT © FreakLu。Git 私有基线与原生 XML 编解码调研参考了 [ArthurkaX/cds-text-sync](https://github.com/ArthurkaX/cds-text-sync)。详见 [许可证](LICENSE) 与 [第三方声明](THIRD_PARTY_NOTICES.md)。
