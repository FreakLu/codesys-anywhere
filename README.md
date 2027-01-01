<p align="center"><img src="assets/brand/app-icon-256.png" width="104" alt="CODESYS Anywhere"></p>

# CODESYS Anywhere

English · [简体中文](README.zh-CN.md)

**Break free from writing Structured Text (ST) inside a legacy Windows-only CODESYS interface — author ST with modern Git workflows in VS Code on macOS, Linux, or Windows, and let AI agents truly understand existing PLC projects through MCP.**

- [Why CODESYS Anywhere](#why-codesys-anywhere) · Cross-platform editing, modern Git workflows, AI project analysis, offline safety boundaries
- [Set up MCP and Skill](#set-up-mcp-and-skill) · Only need AI Agent access? Connect your agent in a few lines
- [Install the VS Code extension](#install-the-vs-code-extension) · Optional — visual sync, dual-rail history, 3-way merge, and project inspection
- [Core capabilities and UI guide](#core-capabilities-and-ui-guide) · Core engine capabilities and VS Code workbench walkthrough
- [Compatibility and safety boundaries](#compatibility-and-safety-boundaries) · Platform matrix, shared folders, troubleshooting, and upgrades

![Pending, syncing, conflict, write-paused, offline, and post-recovery sync states with read-only history diff](docs/media/sync-and-review.gif)

*Shown with a sample project and fictional variables.*

> **Compatibility & safety at a glance**: Works on **native Windows**, as well as **macOS and Linux connected via a Windows VM and shared folder** to Windows CODESYS; pure offline ST static analysis runs natively on all three platforms. 0.9.0 adds read-only monitoring. Physical PLC access is experimental and has not been verified on hardware. Start with a working copy. This is an independent community project unaffiliated with CODESYS Group. → [Full compatibility matrix, version limits & safety boundaries](#compatibility-and-safety-boundaries)

---

## Why CODESYS Anywhere

Traditional CODESYS workflows stay locked inside a heavy Windows desktop IDE and opaque binary files, slowing down daily development and legacy handovers in four ways:

| Traditional pain point | CODESYS Anywhere |
| --- | --- |
| **Locked to a Windows desktop IDE**<br>macOS and Linux engineers cannot edit ST natively and must jump into a VM for even small edits | **Edit across all three OSes, compile natively**<br>CODESYS remains in Windows (native or VM) to compile and save; via a private shared folder and Bridge (a core module of CODESYS Anywhere), macOS, Linux, and Windows all edit ST smoothly with automatic two-way sync on save |
| **Binary projects lack modern Git version control**<br>Opaque `.project`/`.library` files hide line-level diffs and make safe merging painful | **Git-first workflow that never pollutes your branches**<br>Projects clean `src/**/*.st` files and tracks 3-way sync baselines, dual-rail sync history, and line-level read-only diffs in a private Git ref — supporting normal branch switches, reverts, and merge protection without touching your commits or branches |
| **Legacy projects feel like black boxes for people and AI**<br>Tracking task schedules, interlocks, and nested library settings manually is slow and error-prone | **One core powering both AI (51 MCP tools) and VS Code panels**<br>Trace variables, interlocks, call chains, and cross-project CAN frames offline, or inspect live IDE tasks, I/O mappings, and multi-path library parameter differences |
| **Unexpected changes to a running controller** | **Separate engineering writes from monitoring**<br>Online or unknown status blocks engineering writes. Agents need target approval to log in and cannot download, start, write or force values. |

### How it deploys on your OS

CODESYS itself runs only on Windows; here is how each host system connects:

| Your editor OS | Daily ST editing & offline AI analysis | Connecting to Windows CODESYS (sync / build / live config) |
| --- | --- | --- |
| **Windows** | Runs natively | Starts Bridge locally using a normal local folder — no VM needed |
| **macOS** | Runs natively | Pairs with a Windows VM (such as Parallels) + read/write shared folder, with one-click automatic Bridge launch |
| **Linux** | Runs natively | Pairs with a Windows VM or private SMB share; run the workspace launcher script on Windows to connect |

---

## Quick setup

You can **deploy MCP only** (for AI agents), or **add the VS Code extension** for full modern ST editing and visual inspection panels.

### Set up MCP and Skill

If you only want an AI agent (Codex, Claude Code, Cursor, Antigravity, etc.) to inspect, trace, or edit CODESYS projects, one quick setup gets you started:

1. Install **Git** and **Node.js 22+** on the client machine, then download and extract `codesys-anywhere-tools-*.zip` from [Releases](https://github.com/FreakLu/codesys-anywhere/releases) (keep `codesys-anywhere.cjs` beside `bridge-bundle/` — no VS Code or Docker required).
2. Add this stdio server to your AI client (replace both with absolute paths; forward slashes work on Windows) and load the repository's [Agent Skill](skills/codesys-anywhere/SKILL.md):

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

Restart your client and verify tools such as `codesys_status` appear. If the workspace already contains exported `src/**/*.st` files, **offline analysis works immediately on all three OSes**. To export a `.project`/`.library`, sync changes, or run real builds, run `init` once and start the Windows Bridge (see [CLI workflow and offline logs](#cli-workflow-and-offline-logs)).

> **If you only need AI tools, you can start right here.** If you also plan to install the VS Code extension below, install the VSIX first and use **Tools and settings → Copy MCP configuration** in the sidebar to skip downloading the standalone ZIP and typing paths manually.

### Install the VS Code extension

*(Optional — recommended if you want a modern ST editor, Git history views, 3-way conflict merging, and visual inspection panels.)*

**Prerequisites**: Desktop **VS Code ≥ 1.90** and **Git** on the editor machine (verify with `git --version` in a VS Code terminal; on Windows PowerShell you can run `winget install --id Git.Git -e --source winget`, then fully quit and reopen VS Code and your terminal). For ST syntax highlighting, optionally install [Structured Text language Support](https://marketplace.visualstudio.com/items?itemName=serhioromano.vscode-st) (`@id:serhioromano.vscode-st`). On Windows, prepare CODESYS V3.5 SP15 (3.5.15.0) with scripting, device descriptions, and project libraries.

**Step 1 — Install the VSIX**: Download `codesys-anywhere-*.vsix` from [Releases](https://github.com/FreakLu/codesys-anywhere/releases), open **Extensions → … → Install from VSIX…**, and select the file (Bridge scripts are bundled — no Node.js or Python needed). After installation, the **CODESYS Anywhere** icon appears in the Activity Bar (if hidden, run **CODESYS Anywhere: Get Started** from the Command Palette).

**Step 2 — Import a working copy**: Open an empty window or local folder, click the Activity Bar icon, and follow the welcome options (the original file stays untouched while the extension creates a working copy, initializes local Git, and deploys Bridge):

| Welcome option | When to use it |
| --- | --- |
| **Import CODESYS project** | Save and close the original in CODESYS, then pick a `.project` or `.library` visible to VS Code |
| **Start from a template** | Create an independent copy starting from a saved project or library |
| **No project yet?** | Create a project in Windows CODESYS, pick a controller and ST, save and close it, then select it in VS Code |
| **Open existing workspace** | Open a workspace root containing `.codesys-anywhere`, keeping local edits and the sync baseline |

*Cross-platform tip*: On macOS or Linux, confirm the exact Windows path to the new workspace (for example, mapping host `Projects/MyController` to `Z:\MyController`; see [Shared folder setup across systems](#shared-folder-setup-across-systems)).

**Step 3 — Connect and start working**:
- **Native Windows / macOS + Parallels**: Click **Open CODESYS project** in the sidebar (or choose **Create and open in CODESYS** during import). When Bridge is offline, it launches CODESYS in interactive mode by default; dismiss any Windows device or library prompts to complete the initial ST export.
- **Linux or other VMs**: Run `.codesys-anywhere\bridge\start_codesys_daemon.bat` inside Windows, then choose **Connect Workspace** in VS Code.

> **The first connection can take a while.** CODESYS needs to start, open the project, and export the ST files before the project tree fills in. Click once and give it time. If the tree stays empty, check the Windows CODESYS window for a device or library prompt.

<details>
<summary>Expand: Build VSIX from GitHub source / Alternative Bridge launch methods</summary>

#### Build VSIX from source

Build from the repository root with Git, Node.js 22+, and npm (a downloaded GitHub source ZIP cannot be installed directly in VS Code):

```sh
git clone https://github.com/FreakLu/codesys-anywhere.git
cd codesys-anywhere
npm ci
npm run build
npm run package:vsix
```

The built `codesys-anywhere-*.vsix` appears in the repository root and can be installed as above.

#### Alternative Bridge launch methods

- **Working copy already open in CODESYS, Bridge offline**: In CODESYS open **Tools → Scripting → Execute Script File** and select `.codesys-anywhere\bridge\codesys_anywhere_daemon.py` under the workspace root (paste the full Windows path if the folder is hidden), then connect in VS Code.
- **CODESYS headless mode (runs without opening the CODESYS UI window) / Manual launcher path**: Use **Tools and settings → Advanced** for **Launch Bridge…** (supports headless mode), **Copy Windows launcher path**, or **Deploy Bridge…**.
- **Important**: Opening CODESYS from its desktop shortcut does not start the workspace Bridge. Keep one Bridge per workspace, and use separate workspaces for independent projects.

</details>

---

## Core capabilities and UI guide

Below is a concise overview of the shared Core and MCP capabilities, followed by a walkthrough of the VS Code workbench showing how visual panels and AI tools work together.

### Core engine and MCP overview

The VS Code extension, standalone CLI, and MCP Server share the same `@codesys-anywhere/core` engine and Windows Bridge across four capability groups:

1. **Two-way sync & real compilation**: Open or switch `.project`/`.library` files, run Git-backed 3-way ST sync, create or delete POUs/DUTs/GVLs/Actions, pause safely during Git conflicts or structural object changes, and run real CODESYS builds or library checks with diagnostics mapped to exact `.st` lines.
2. **Offline ST static analysis & cross-project diff** *(no Windows required)*: Search declarations and candidate reads/writes by variable or scope, trace upstream/downstream signals (separating data `inputs` from interlock `guards`/`conditions`), walk static call chains, check repeated `AT` addresses, inspect CAN calls, and compare ST files or CAN send/receive frames across two workspaces.
3. **Live IDE configuration & multi-path library parameters**: Read-only snapshots of project settings, tasks, devices, connectors, I/O mappings, IDE precompile/build messages, plus level-by-level nested library dependency trees and same-library parameter value differences.
4. **Offline field log inspection**: Query user-supplied CSV samples or classic `candump` logs placed under `.codesys-anywhere/evidence/`.

Once MCP is connected, you can prompt your agent directly (start with read-only checks):

> Check the Bridge and project name. List the programs called by cyclic tasks and flag anything you could not read. Do not sync, edit, or save.

> Use `codesys_get_library_parameters` to find `Channels`. Show the path, version, and value of each reference. Then find where the receive variable is written and which conditions can skip the update.

<details>
<summary>Expand: All 51 MCP tools and matching CLI commands</summary>

| Category | Purpose | MCP tools | CLI commands |
| --- | --- | --- | --- |
| **Workspace & status** | Live heartbeat, init, launch Bridge, open/switch project | `codesys_status` / `codesys_init_workspace` / `codesys_launch_daemon` / `codesys_open_project` | `status` / `init` / `launch-daemon` / `open` |
| **Objects & editing** | List, read, create, and delete ST objects | `codesys_list_objects` / `codesys_read_object` / `codesys_create_object` / `codesys_delete_object` | `list` / `read` / `create` / `delete` |
| **Sync & build** | 3-way sync (with `reviewToken` support), build, resolve conflicts, save binary | `codesys_sync` / `codesys_build` / `codesys_resolve_conflict` / `codesys_save_project` | `sync` / `build` / `resolve` / `save` |
| **Inspection & diagnostics** | Sectioned config snapshot, diagnosis, IDE messages, capabilities, ST integrity | `codesys_inspect_project` / `codesys_diagnose_project` / `codesys_read_messages` / `codesys_get_capabilities` / `codesys_check_integrity` | `inspect` / `diagnose` / `messages` / `capabilities` / `integrity` |
| **ST signal tracing** | Variable declarations, candidate references, upstream/downstream traces & interlocks | `codesys_search_variables` / `codesys_find_references` / `codesys_trace_signal` | `variables` / `references` / `trace` |
| **Source & calls** | Source line ranges, static call chains, repeated `AT` addresses | `codesys_read_source_range` / `codesys_get_call_chain` / `codesys_analyze_addresses` | `source` / `calls` / `addresses` |
| **Tasks & I/O links** | Join IDE tasks to ST calls; join I/O mappings to variables & addresses | `codesys_analyze_execution` / `codesys_trace_io` | `execution` / `io` |
| **Libraries & parameters** | Nested library tree, multi-path parameter differences, library `parameterlist` defaults | `codesys_get_library_tree` / `codesys_get_library_parameters` / `codesys_get_parameter_declarations` | `libraries` / `parameters` / `defaults` |
| **Compare & CAN** | Compare ST across workspaces, CAN candidates, cross-workspace CAN frames | `codesys_compare_projects` / `codesys_analyze_can` / `codesys_compare_protocols` | `compare` / `can` / `frames` |
| **Offline evidence** | Read CSV or classic `candump` logs in `.codesys-anywhere/evidence/` | `codesys_query_history` | `history` |
| **Bridge** | Check or upgrade the workspace copy | `codesys_bridge_status` / `codesys_upgrade_bridge` | `bridge-status` / `upgrade-bridge` |
| **Online access** | Status, request, login, logout, revoke | `codesys_online_status` / `codesys_online_request` / `codesys_online_login` / `codesys_online_logout` / `codesys_online_revoke` | `online-status` / `online-request` / `online-login` / `online-logout` / `online-revoke` |
| **Watch** | Find, read, sample and inspect history | `codesys_watch_signals` / `codesys_watch_snapshot` / `codesys_watch_sample` / `codesys_watch_history` | `watch-signals` / `watch-snapshot` / `watch-sample` / `watch-history` |
| **Tasks** | Progress, results, cancellation and diagnosis | `codesys_watch_progress` / `codesys_watch_result` / `codesys_watch_cancel` / `codesys_watch_diagnose` | `watch-progress` / `watch-result` / `watch-cancel` / `watch-diagnose` |
| **Captures** | Read a recording or summarize offline data | `codesys_read_watch_capture` / `codesys_summarize_samples` | `read-watch-capture` / `summarize-samples` |
| **Legacy simulation** | Single-use IDE selection or demo | `codesys_capture_project` / `codesys_capture_simulation` | `capture-project` / `capture-simulation` |

*Security note*: The MCP server also exposes write tools. For read-only access, restrict allowed tools in your client and require approval before mutations. Review data permissions before sending source or diagnostics to an external model.

</details>

### Two-way sync, status, and build loop

From the top of the VS Code sidebar you can switch projects, search or create **Project objects** (right-click a folder to create an object in place and preview both project and local paths), and monitor live sync status between VS Code and CODESYS.

![A saved declaration syncing to the open working copy](docs/media/sync-workbench.png)

**Daily workflow**:

1. **Edit in VS Code → auto-sync to CODESYS**: Saving `src/**/*.st` triggers sync after a 300 ms debounce. The center facet turns amber while edits are pending, and the seven outer facets animate in sequence during sync; a pulse along the line confirms an active Bridge heartbeat. An asterisk in CODESYS means the binary copy still needs saving.
2. **Edit in CODESYS → auto-pull to VS Code**: Press **Ctrl+S** in CODESYS. With **Auto Sync on Save** enabled, the extension checks for saves roughly every 2.5 seconds (automatic pull waits if local ST buffers are unsaved; use **Sync now** to compare with IDE memory immediately).
3. **Keep working offline**: After the initial export you can close Windows and edit ST locally; if only CODESYS was open, save the working copy before exiting. When both sides are back online, click **Connect Workspace** to sync.
4. **Build and save**: Click **Build and save** to rebuild the application or check library pool objects and map errors/warnings straight to the VS Code **Problems** panel. **Auto-build and automatic binary saving are off by default** — the binary working copy is saved only after a conflict-free check with zero errors (you can still run **Build only** or **Save project** under **Tools and settings → Advanced**).

| Status color | Meaning |
| --- | --- |
| ⚪ Gray | Bridge heartbeat expired (8 s default), disconnected target, or no build yet |
| 🔵 Cyan | Connecting, syncing, or building |
| 🟢 Green | Bridge online, baseline synced, or clean build with zero errors/warnings |
| 🟡 Yellow | Pending edits (including unsaved buffers), waiting for Git / object review, stale build, or warnings |
| 🟠 Orange | PLC logged in, login state unknown, or read-only IDE version — writes paused |
| 🔴 Red | Disconnected center mark, sync conflict, Git conflict / interrupted-write pause, wrong target, sync error, or build failure |

*Working with AI agents*: After an agent edits ST, you can verify and save from the sidebar with **Sync now** or **Build and save**, or authorize the agent to run `codesys_sync` / `codesys_build` in a loop before you confirm saving the binary.

### Dual-rail sync history and 3-way conflict merge

**Sync history** is expanded by default and shows the last 60 private baseline commits touching the source folder (drag the divider above history to resize, or double-click to reset).

![The latest inbound history entry opens a read-only diff of the delayMs declaration](docs/media/dual-rail-history.png)

- **See who changed what at a glance**: **VS Code** is the left rail and **CODESYS** is the right rail. A filled dot marks the source side when known, the arrow points to the receiving side, and green/red counters show lines added and removed (visible on expand in narrow sidebars). Click any filename to open a read-only diff isolated to that sync.
- **Auto-merge non-overlapping edits, resolve conflicts safely**:
  1. On `CONFLICT`, click the object or **Review conflicts → Open Merge Editor** (opens the native VS Code 3-way merge editor with CODESYS top-left, local top-right, and merged result below; falls back to a two-pane diff if unavailable).
  2. Review changes and save `result.st` (drafts live in `.codesys-anywhere/conflicts/`; **saving or closing the draft does not apply it** — keep this folder private because it contains source snapshots).
  3. Click **Apply merge result** from the sidebar primary button, notification, or conflict picker and confirm. You can also choose **Keep VS Code version** or **Keep CODESYS version** (for deletion conflicts, check **Compare versions** and copy any needed local code outside `src/` first). Finish with **Build and save**.

*CLI note*: CLI `resolve` requires `--strategy accept-local` or `--strategy accept-remote` (replaces the whole object). Use the VS Code merge editor for line-by-line resolution.

### Project checks and deep analysis

Expand **Project checks** in the sidebar to inspect live read-only project configuration, trace signals, and compare multi-path library parameters without leaving VS Code. Every view shares the same underlying data as the MCP tools, making it easy for an agent to narrow down suspects before you verify them visually in code.

#### Configuration overview and one-click diagnosis

![An example task with a 20 ms interval, a watchdog, and a candidate ST file](docs/media/project-checks.png)

| What you want to check | Where to look under **Project checks** |
| --- | --- |
| Compiler version and project defines | **Project configuration → Project** |
| Which cyclic task calls a program | **Tasks and calls** (interval, priority, watchdog, call list, and name-matched candidate ST files; verify full application path in CODESYS if names repeat) |
| Which library version a placeholder resolves to | **Libraries** (preserves original `#` placeholders, namespace, version, and expandable direct dependencies) |
| Where a channel is wired or what maps to an IEC address | **Devices and connectors**, **I/O mappings** (search variables or IEC addresses and expand matching parameters on the same path) |
| Overall project risks and dual-side ST consistency | **Diagnose project** (checks repeated IEC addresses, version differences, tasks without listed calls, and read gaps without syncing or building), **Compare ST on both sides**, and **Environment and compatibility** |

#### Trace a variable (works offline)

Want to know what drives `Ready` or what a change will affect? Place your cursor on a variable, open **Project checks → Trace variable**, choose **Upstream** (or **Downstream** / **Reads and writes**), and click **Trace**. If multiple declarations share the name, pick the declaration to narrow the scope. Expand any row to inspect **Inputs**, **Conditions**, and **Earlier branches**, and click **Open source** to jump directly to that ST line.

![Assignments, input variables, and branch conditions for Ready](docs/media/variable-trace.png)

**Works even while Bridge is offline** (reads saved ST only; unsaved editor buffers are excluded). You can also ask your AI agent to invoke `codesys_trace_signal` / `codesys_find_references` for multi-hop interlock checks or cross-project CAN frame reviews.

#### Compare multi-path library parameters

With the bound working copy open in CODESYS and Bridge online, open **Project checks → Library parameters**, enter a parameter or library name, and click **Read parameters**.

![Channels reads as 8 and 2 across two reference paths to the same library version](docs/media/library-parameters.png)

**Example: Why does the same library report two channel counts?**

In the example above, the same version of `BusLib` (`1.0`) is referenced both directly by the application and indirectly through `DeviceLib`, with different `Channels` values (`8` vs `2`):

| Reference path | Library version | `Channels` value |
| --- | --- | --- |
| Application → `BusLib` | 1.0 | `8` |
| Application → `DeviceLib` → `BusLib` | 1.0 | `2` |

Both the UI panel and MCP (`codesys_get_library_parameters`) preserve every reference path and flag value differences (MCP sets `valueReview` and `compiledValuesVerified: false`). **Neither guesses which value the compiler used** based on reference order, nesting depth, or prior field experience — giving you exact evidence to verify both paths in Library Manager.

- **Analysis boundaries**:
  - Nested library traversal reads direct references first and walks dependencies level by level up to **8 levels, 256 references, and 64 parameters per reference**. If `coverage` is `partial` or truncated, check `issues` and narrow your query with pagination.
  - Static traces aggregate struct members and array indices under their root variable; pointers, aliases, dynamic indices, and closed external libraries can interrupt traces and cannot replace runtime scan evidence. CAN protocol comparison recognizes common named arguments, literal IDs, and explicit bit accesses in the same file; verify whole-byte packing and vendor calls manually.

---

## Workspace layout and Git isolation

Both the import wizard and CLI `init` create a standard workspace (always open the **workspace root** in VS Code, not `src/` or `project/`):

```text
Controller-workspace/
├── project/Controller.project       Working copy opened and saved by CODESYS
├── src/                             Editable ST exported after first connection
├── .codesys-anywhere/
│   ├── original/                    Initial import backup (separate from rolling backups)
│   ├── bridge/                      Windows Bridge scripts and launchers
│   ├── backups/                     Rolling backups created on save
│   └── …                            Config, object map, state, conflict drafts, and queue
├── .git/                            Your local Git history + private sync baseline
└── .gitignore
```

- **Zero interference with your Git workflow**: Three-way sync baselines live exclusively in `refs/codesys-anywhere/base` using a temporary Git index — never moving `HEAD`, touching `.git/index`, or adding commits to your branches. Make your own commits normally in VS Code Source Control or the terminal.
- **Automatic exclusion of runtime files**: Fresh imports add `/.codesys-anywhere/`, `/project/`, `.DS_Store`, and `Thumbs.db` to `.gitignore` (for older workspaces, use **Tools and settings → Advanced → Exclude runtime files locally** without untrack-deleting existing files; toggle Explorer visibility via **Show or hide runtime files**). No Git remote is configured automatically; review ST files for confidential logic before pushing or sharing with external AI services.

### Switch branches, roll back, and merge safely

Use VS Code Source Control or standard Git commands as usual. After switching branches, checking out a historical commit, or running `revert`, ordinary ST edits on existing objects re-compare and sync once file events settle (with automatic sync enabled and the bound working copy connected). **Note: checking out an older commit can also update open IDE memory** — use a Git diff view if you only want to inspect history.

- **Auto-wait during Git conflicts**: When a merge or rebase hits conflicts, sync pauses and points you to Source Control. Once you resolve, save, stage, and finish the merge or continue the rebase, the result syncs straight to the IDE with no second conflict unless CODESYS also changed the same lines independently. If leftover conflict markers are detected in the private sync baseline (`baseline`), sync pauses and asks you to verify resolved ST and run a manual sync to repair the baseline.
- **Review object additions and deletions first**: When a branch switch, merge, or rename adds or removes ST objects, automatic writes pause and the primary button switches to **Review object changes**. Confirm the current branch and paths, then click **Apply and sync** (a rename can delete and recreate an object with a new identifier; any further change invalidates the pending review).
- **Branch switch mid-write protection**: If the branch changes while a write to the IDE is in flight, read-back detection pauses immediately and preserves disk files and the previous baseline rather than overwriting them. Because the IDE request may already have landed, compare both sides under **Project checks** before retrying manually.
- **Git rollback scope**: Git only restores tracked files; device trees, tasks, library parameters, and the binary working copy do not roll back automatically with ST. If auto-sync is off or file events were missed, click **Sync now** after Git finishes.
- **CLI / MCP pause contract**: When paused, the CLI exits with code `2` and MCP returns `isError` with `gitPause.reason` and `gitPause.review`. Only after a person approves every listed path may you pass `gitPause.review.token` via `sync --review-token <token>` or `codesys_sync`'s `reviewToken`. It can never bypass Git conflicts or PLC safeguards.

---

## Compatibility and safety boundaries

### Platform support matrix

| Platform | Offline ST analysis (CLI / MCP) | VS Code extension + live Bridge sync/build | One-click Windows Bridge launch | Current verification status |
| --- | --- | --- | --- | --- |
| **Windows 11 (ARM64 / native)** | ✅ Native | ✅ Live IDE verified (shared workspace) | ✅ Supported | Verified on SP15 for two-way saves, conflict merge, history diff, and task inspection; test fresh local-drive imports and x64 on a disposable copy |
| **macOS + Parallels Windows** | ✅ Native | ✅ Live IDE verified | ✅ Supported (discoverable VM & `.bat` association) | Verified on SP15 for two-way sync, Git branch/conflict protection, auto-launch Bridge, and nested library parameter differences |
| **Linux (ARM64 / x64)** | ✅ Native | ⏳ Offline & simulator tests passing | Manual `.bat` launch in Windows | Linux ARM64 passed build, simulator sync, and packaging tests |

### CODESYS version policy

- **Write eligibility**: Writes are enabled only for detected **CODESYS V3.5 SP15 (3.5.15.0)** installations and the bundled simulator. Treat other IDE versions as **read-only**.
- **Dependencies**: The import wizard copies only the selected `.project` or `.library` file. Restore `.projectarchive` files in CODESYS first and install device packages, libraries, and external resources separately in Windows CODESYS.
- **Read-only configuration**: Project inspection, diagnosis, and library parameter queries are read-only snapshots. Make configuration edits in CODESYS and re-read. Only `empty` confirms an empty exposed collection; check `issues` and `manual` for `partial`, `error`, or `unavailable` sections.

### Shared folder setup across systems

- **Native Windows**: Use a regular local folder.
- **macOS / Linux + VM**: Share a **dedicated read/write folder** in the VM settings (never share your entire home directory). If your VM lacks shared folders, map a private SMB share as a network drive in Windows Explorer restricted to trusted accounts.
- **Path mapping example**: If host `Projects` maps to `Z:\` in Windows, enter `Z:\MyController` for `Projects/MyController`. Always supply the **workspace root** (above `src` and `project`).
- **Quick sanity check**: Confirm both systems can read and write the same blank test file inside the shared folder, and run only one sync client per workspace at a time.

### 0.9.0 monitoring and access

1. Open the saved, bound project in the interactive Windows IDE and run the updated Bridge. Choose **Manage Online Read Access** in VS Code, or use `codesys_online_status` and `codesys_online_request` directly from MCP without VS Code. The request returns immediately. An operator checks the project, application and gateway route in CODESYS once. Check status again after approval.
2. The Windows user profile retains approval for the same workspace, project, application, device, route and IDE version. It applies to trusted clients with workspace queue access. Restrict access to this folder. A route cannot uniquely identify hardware. Revoke and recheck before replacing a controller. Device authentication may still be required.
3. Reuse an existing manual login. If necessary, `codesys_online_login` uses [Keep](https://content.helpme-codesys.com/en/ScriptingEngine/ScriptOnline.html) without download, online change or start. Only when `readable` is true, find instance paths with `codesys_watch_signals` and read them with `codesys_watch_snapshot`. Check STOP, mismatches or missing capabilities in the IDE. Reload the Bridge after saving or switching projects if necessary.
4. Pass 1–8 comma-separated names to `codesys_watch_diagnose`. Samples span 1–1800 seconds. Over 30 seconds, a task ID returns immediately. Use `codesys_watch_progress` and `codesys_watch_result` for progress and partial or final results. Keep the returned login `lease` private and only release a session you created. Revocation and logout are separate.
5. VS Code Watch and inline values share the reader. Active Watch history sharing and automatic recording are on by default. Each recording keeps up to the last 30 minutes locally in `.codesys-anywhere/evidence/` as JSON for offline replay and CSV export. Disable `codesysAnywhere.shareWatchHistory` and `codesysAnywhere.autoSaveWatchRecordings` separately in user settings. Neither revokes independent sampling nor deletes files. Protect recorded data.

- **Simulation commands** in VS Code can run the simulation and optionally replace its program. They are unavailable for device targets.
- **Automatic online write lock**: Whenever the active application is logged into a PLC or login state is unknown, all mutating IDE writes are refused and edits queue safely on disk.
- **Verification**. SP15 simulation has been exercised manually. Physical targets and other IDE versions remain unverified. Versions 3.5.10 through 3.5.22 are candidates for capability checks only, requiring session, monitoring and [application match](https://content.helpme-codesys.com/en/ScriptingEngine/ScriptApplication.html) APIs. The platform table covers engineering workflows.

---

## Troubleshooting and upgrades

### Common issues

| Symptom | What to do |
| --- | --- |
| **Git reports `dubious ownership`** *(common on shared drives)* | Run `git status` in the Windows workspace, verify the network path and owner, and **only for that trusted repo** run the exact `safe.directory` command Git prints (keep slashes and `%(prefix)` intact; never use `*`). Re-run `git status`; history retries automatically, or run **Developer: Reload Window**. |
| **Bridge offline or empty object tree** | Check Windows drive mapping and whether CODESYS is waiting on a device/library dialog. Restart the workspace Bridge and click **Connect Workspace**. |
| **PLC logged in or status unknown** | Keep edits local; confirm the active application is logged out and the online API responds in CODESYS before retrying. |
| **Wrong project or baseline mismatch** | Stop writing and preserve `src/` and the working copy. Verify Windows has the expected working copy open; if the baseline is inconsistent, import the saved binary into a fresh workspace and compare preserved edits. |
| **Workspace busy / stale lock** | Wait for the other client. Only inspect or remove `.codesys-anywhere/operation.lock` after confirming every writer process has exited. |
| **MCP client cannot find `node`** | Run `where.exe node` on Windows or `command -v node` on macOS/Linux and put the full executable path in `command` (e.g. `C:/Program Files/nodejs/node.exe`). Running `mcp` directly in a terminal waits on stdio with no menu by design. |

### Upgrading an existing workspace and refreshing Bridge

When upgrading to a newer extension or tools release (for example **0.7.1** for variable tracing, multi-path library parameters, and Git sync protection), **keep your existing workspace, Git history, and metadata folders**:

1. Save any pending edits in CODESYS and close the old Bridge process (close its CODESYS window).
2. Install the new VSIX (or replace the extracted standalone tools folder).
3. Refresh the workspace Bridge scripts:
   - **VS Code**: Run **Tools and settings → Advanced → Deploy Bridge…** using the existing path mapping;
   - **Standalone CLI**: After verifying existing config, run `node codesys-anywhere.cjs init --workspace "/work/Controller" --json` without path overrides to refresh bundled scripts.
4. Restart the Windows Bridge and reconnect the workspace.

### CLI workflow and offline logs

<details>
<summary>Expand: Standalone CLI workflow and offline evidence log format</summary>

#### 1. Initialize and connect a working copy

The CLI does not copy your original project. Create a workspace directory, place a saved copy under `project/`, and run these commands from the extracted tools folder (always pass `--workspace` explicitly in scripts):

```sh
# Initialize workspace and deploy Bridge (use the same path twice on native Windows)
node codesys-anywhere.cjs init --workspace "/work/Controller" --win-path "Z:/Controller" --project project/Controller.project --json

# Launch Bridge on native Windows or Parallels (start once; use the .bat manually elsewhere)
node codesys-anywhere.cjs launch-daemon --workspace "/work/Controller" --json

# Verify data.bridgeOnline, data.heartbeat.projectOpen, and openProjectPath
node codesys-anywhere.cjs status --workspace "/work/Controller" --json

# Open the copy and export/reconcile ST (skip for read-only checks on an already open project)
node codesys-anywhere.cjs open project/Controller.project --workspace "/work/Controller" --json
node codesys-anywhere.cjs list --workspace "/work/Controller" --json
node codesys-anywhere.cjs inspect tasks --workspace "/work/Controller" --json

# Sync, build, and save after review (if paused for object review, pass --review-token <token> only after approving listed paths)
node codesys-anywhere.cjs sync --build --save --workspace "/work/Controller" --json
```

**CLI exit codes**: `0` = succeeded; `1` = argument or runtime error; `2` = unmet outcome (queued edits, conflict, Git protection pause, or failed build — inspect the JSON payload).

#### 2. Offline variable tracing & live library parameter queries

The first four commands read saved ST offline; the last two require the updated Bridge connected to the matching project in Windows CODESYS:

```sh
node codesys-anywhere.cjs variables --query Enable --workspace "/work/Controller" --json
node codesys-anywhere.cjs references --variable Enable --scope Main.st --workspace "/work/Controller" --json
node codesys-anywhere.cjs trace --variable Enable --scope Main.st --direction upstream --depth 3 --workspace "/work/Controller" --json
node codesys-anywhere.cjs source --file Main.st --start 12 --limit 8 --workspace "/work/Controller" --json
node codesys-anywhere.cjs libraries --query Motion --workspace "/work/Controller" --json
node codesys-anywhere.cjs parameters --query Channels --workspace "/work/Controller" --json
```

Pass `nextOffset` back via `--offset` to paginate (default 25 rows, max 100; files and IDE snapshots can change between pages).

#### 3. Offline evidence logs (`history` / `codesys_query_history`)

Place your own exports under `.codesys-anywhere/evidence/` inside the workspace (max **4 MiB** per file):
- Unquoted CSV with header `time,signal,value`;
- Classic CAN log lines such as `(1.25) can0 123#00FF`.

Rows keep original file order, blank values remain unknown (never treated as zero), and numeric time deltas keep their original unit. Query sensitive field records only in a trusted client.

</details>

---

### Languages and license

- **Display language**: The VS Code sidebar, menus, and reports follow VS Code's display language (currently English and Simplified Chinese, falling back to English; some technical fields and native compiler diagnostics stay in their original language).
- **License & credits**: MIT © FreakLu. Git baseline and native XML research drew on [ArthurkaX/cds-text-sync](https://github.com/ArthurkaX/cds-text-sync). See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
