# System Architecture — CODESYS Anywhere

## 1. High-Level Topology ("One Core, Dual Frontends")

```mermaid
flowchart LR
    subgraph Host["Editing Host (macOS / Windows / Linux)"]
        VSC["VS Code Extension<br/>Modern Telemetry UI · Abstract Tree · Problems"]
        MCP["Agent Tools (@codesys-anywhere/agent-tools)<br/>MCP stdio Server · JSON CLI · SKILL.md"]
        CORE["@codesys-anywhere/core<br/>3-Way Sync · SP15/SP16+ Codec · Scheduler"]
        GIT[("Workspace Git Repo<br/>Working Tree + refs/codesys-anywhere/base")]
    end

    subgraph Transport["Shared-Folder Atomic Queue (V0.1) / TCP (V0.2)"]
        FSQ["FileQueueTransport<br/>Atomic .tmp→rename · Path Mapper · Heartbeat"]
    end

    subgraph Win["Windows CODESYS Host (Parallels / VMware / Local)"]
        AGT["codesys-bridge (IronPython 2.7 / Python 3)<br/>WinForms UI Timer · Empty-Window Boot · Safety Firewall"]
        IDE["CODESYS V3.5 IDE (SP15–SP22+)<br/>projects.open() · .project / .library · Compiler"]
    end

    VSC --> CORE
    MCP --> CORE
    CORE <--> GIT
    CORE <--> FSQ
    FSQ <--> AGT
    AGT <--> IDE
```

## 2. Package Responsibilities

### 2.1 `@codesys-anywhere/core` (`packages/core`)
Pure TypeScript/Node.js engine:
- **`codec/`**: Dual-format CODESYS native XML ↔ `.st` codec supporting both **SP15 `Array[@Name="TextLines"]`** and **SP16+ `Single[@Name="TextBlobForSerialisation"]`**, `// --- implementation ---` section projection, and `.codesys-anywhere/object-map.json`.
- **`git/`**: `GitBaselineStore` managing `refs/codesys-anywhere/base` via an isolated temporary `GIT_INDEX_FILE` plus 3-way text merge via `git merge-file -p`.
- **`transport/`**: `FileQueueTransport` over shared folders (`.codesys-anywhere/transport/{requests,responses,agent-heartbeat.json}`) with bidirectional `macWorkspacePath` ↔ `windowsWorkspacePath` translation.
- **`sync/`**: `ThreeWaySyncEngine` & `AutoSyncScheduler` handling debounced save-to-sync, write-echo suppression, object CRUD (`PROGRAM`, `FUNCTION_BLOCK`, `FUNCTION`, `DUT`, `GVL`, `ACTION`), offline/PLC-online queueing, and conflict state persistence.
- **`diagnostics/`**: Maps CODESYS compiler/library-check diagnostics to exact `.st` file URIs and 1-based line numbers across declaration and `// --- implementation ---` sections.

### 2.2 `codesys-bridge` (`packages/codesys-bridge`)
Dual IronPython 2.7 (`scriptengine`) and CPython 3 compatible bridge:
- **`bridge_core.py`**: Handles `ping`, `get_status`, **`open_project`** (`projects.open(...)` with dirty/online guard, allowing cold or empty-window startup!), `export_snapshot`, `read_objects`, `apply_changes` (`textual_declaration.replace` / `textual_implementation.replace`, `create_pou`/`create_dut`/`create_gvl`/`create_action`, object deletion, read-back verification), `build` (`active_application.rebuild()` for `.project`, `check_all_pool_objects()` for `.library`), `save_project`, and rolling backups.
- **Physical Safety Firewall**: Hard-excludes PLC online login, download, variable forcing, and runtime start/stop APIs.
- **`daemon_runner.py` & `scripts/`**: Non-blocking WinForms `Timer` daemon (`codesys_anywhere_daemon.py` anchored in `AppDomain.CurrentDomain`), Windows launcher (`start_codesys_daemon.bat`), and one-shot scripts (`01_export.py`, `02_sync_once.py`, `03_build.py`).
- **`mock_runtime.py`**: High-fidelity `MockCodesysRuntime` modeling SP15 `TextLines` and SP16+ XML formats, empty-window `projects.open()`, object CRUD, PLC-online lock, and compiler error injection for deterministic macOS E2E tests.

### 2.3 `@codesys-anywhere/agent-tools` (`packages/agent-tools` + `skills/codesys-anywhere`)
- **MCP Server (`codesys-anywhere mcp`)**: Zero-bloat JSON-RPC 2.0 stdio MCP server exposing `codesys_status`, `codesys_open_project`, `codesys_list_objects`, `codesys_sync`, `codesys_create_object`, `codesys_delete_object`, `codesys_build`, `codesys_resolve_conflict`, and `codesys_save_project`.
- **Structured CLI (`codesys-anywhere <cmd> --json`)**: Deterministic JSON CLI for shell-capable AI agents and automation scripts.

### 2.4 `codesys-anywhere` VS Code Extension (`packages/vscode-extension`)
- **Modern Minimalist Geek UI**: Abstract geometric vector iconography (zero legacy CODESYS skeuomorphism), Linear/Vercel-inspired dark-adaptive Telemetry & Control WebviewView, minimalist Object Graph TreeView, compact Status Bar telemetry pills, Problems panel integration, and 1-click 3-Way Conflict Resolver.
