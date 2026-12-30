<p align="center"><img src="assets/brand/app-icon-256.png" width="104" alt="CODESYS Anywhere"></p>

# CODESYS Anywhere

English · [简体中文](README.zh-CN.md)

**Edit Structured Text (ST) in VS Code and give your AI agent access to an existing CODESYS project through MCP or the CLI.**

Taking over a legacy PLC project? Start with the task that calls the main program, follow it to the ST file and check which libraries the application uses. Explore the project in the sidebar or ask an agent to trace the calls. Save edits in either editor and keep using the project's own Windows CODESYS installation for compilation.

- [Install the VS Code extension](#install-the-extension) for two-way editing, conflict resolution and compiler diagnostics.
- [Use MCP or the CLI on its own](#cli-and-ai-tools) to connect an agent or script without VS Code.
- [Trace a signal](#follow-a-signal-through-saved-st) to find writers, follow interlocks, check nested library settings or compare CAN senders and receivers.
- [Set up a workspace and Bridge](#first-project) on Windows or across a shared folder.

![Sync states from pending edits and conflicts to offline work and a recovered history diff](docs/media/sync-and-review.gif)

*An illustrated example with made-up data. Prefer still images? See [sync](docs/media/sync-workbench.png) and [history](docs/media/dual-rail-history.png).*

**Work on a copy.** The import wizard leaves the original where it is. Check the working copy before deciding whether to adopt it. This independent community project is unaffiliated with CODESYS Group.

## Compatibility

Two setups passed two-way saves and conflict resolution on copies of CODESYS V3.5 SP15 (3.5.15.0) projects. One used VS Code on macOS with Windows in Parallels. The other ran both editors in Windows 11 ARM64 using the same shared workspace.

Linux ARM64 passed build, simulator and packaging tests. A live Linux-to-Windows IDE test is still pending. Writes are limited to detected 3.5.15.0 installations and the simulator. Treat other IDE versions as read-only.

**Offline engineering only.** Writes are blocked when PLC login is active or unknown. The guard has not been verified with a logged-in physical controller. Start with a disposable copy.

## Install the extension

You need desktop VS Code 1.90 or later and Git on the editor computer. Run `git --version` in a new VS Code terminal. For two-way sync and compilation, have Windows CODESYS V3.5 SP15 (3.5.15.0) with scripting, device descriptions and project libraries available. For a VM or a second machine, choose a private folder that both systems can read and write.

**Already have a VSIX?** Skip the build. In VS Code, open **Extensions → … → Install from VSIX…** and choose `codesys-anywhere-*.vsix`. The extension includes the Bridge scripts. You don't need Node.js, Python or an MCP client for this installation.

**Starting from GitHub?** Check [Releases](https://github.com/FreakLu/codesys-anywhere/releases) for a `.vsix` attachment. If there isn't one, build from source with Git, Node.js 22 or newer and npm. The source ZIP itself cannot be installed in VS Code. If you already extracted the ZIP, open a terminal at the folder containing the root `package.json` and start at `npm ci`.

```sh
git clone https://github.com/FreakLu/codesys-anywhere.git
cd codesys-anywhere
npm ci
npm run build
npm run package:vsix
```

The package appears in the repository root. Install it as described above. If prompted, reload the window. In Extensions, search for `@installed CODESYS Anywhere`. You should see **CODESYS Anywhere** and its cube icon in the Activity Bar. If the icon is hidden, use the Command Palette and run **CODESYS Anywhere: Get Started**.

### Git and ST highlighting

Install [Git](https://git-scm.com/downloads) where VS Code or the CLI runs. In Windows PowerShell, run `winget install --id Git.Git -e --source winget`. Fully quit VS Code and your terminal, reopen them and check `git --version`. A Windows host running only Bridge does not need Git.

For ST highlighting like the examples, search Extensions for `@id:serhioromano.vscode-st` and install [Structured Text language Support](https://marketplace.visualstudio.com/items?itemName=serhioromano.vscode-st). Colors depend on your theme. Highlighting is optional.

### Share the workspace with Windows

When both editors run on Windows, use a local folder. On macOS or Linux, add a dedicated read/write folder in the VM's shared folder settings. If the VM lacks folder sharing, map a private SMB share as a network drive in Windows Explorer. Restrict access to trusted accounts and share only the project directory.

If the host's `Projects` folder maps to `Z:\`, enter `Z:\MyController` for `Projects/MyController`. Check that both systems can read and write the same blank test file. Give the wizard the Windows path to the **workspace root**, above `src` and `project`. Run one sync client at a time.

**Git reports `dubious ownership`?** Run `git status` in the Windows workspace and verify the network path and owner. Only for a repository you trust, run the exact `safe.directory` command Git prints. Keep the slashes and any `%(prefix)` intact. Never use a wildcard. Check `git status` again. History retries automatically. If needed, run **Developer: Reload Window**.

## First project

Start in an empty window or open a single local folder. These are the choices in the Activity Bar.

| Choose | When to use it |
| --- | --- |
| **Import CODESYS project** | Save and close the original in CODESYS. Pick a `.project` or `.library` visible to VS Code. |
| **Start from a template** | Use a saved project or library as the starting point for a new copy. |
| **No project yet?** | Create a project in Windows CODESYS, choose a device and ST, save it and close it. Return to VS Code to select the file. |
| **Open existing workspace** | Pick the folder containing `.codesys-anywhere`. This retains the baseline and any pending edits. |

An open empty folder is used directly. Choose **Create a separate workspace** for another location. With no folder open, choose a Windows-visible parent and confirm or edit the suggested name. With existing files, choose where to initialize. Reserved paths such as `src`, `project` and `.codesys-anywhere` block in-place import. On macOS or Linux, confirm the exact path to the new workspace as seen by Windows. A proposed drive letter is only a suggestion. If the original is visible only inside Windows, place a saved copy on the share first.

Review the destination and click **Create and open in CODESYS** or **Create Workspace** for offline setup. The extension makes an initial backup and working copy, initializes local Git, deploys Bridge and opens the workspace. It copies only the selected file. Restore archives in CODESYS first and separately provision libraries, device packages and external resources.

```text
Controller-workspace/
├── project/Controller.project       Working copy saved by CODESYS
├── src/                            Editable ST after first connection
├── .codesys-anywhere/
│   ├── original/                    Initial backup, separate from rolling backups
│   ├── bridge/                      Windows scripts and launchers
│   ├── backups/                     Rolling backups after changes
│   └── …                            Configuration, object map, state and transport
├── .git/                           Local history and private sync baseline
└── .gitignore
```

Open the **workspace root** in VS Code. The guided setup excludes project binaries and runtime data from normal Git staging. ST files can still contain confidential business logic. Review them before sharing. No remote is configured automatically.

## Connect, edit and save

### Install and start Bridge

Bridge runs inside Windows CODESYS. **Importing a project copies the bundled scripts into the workspace.** No separate installer or second copy of VS Code is required. In Windows Explorer, look for `start_codesys_daemon.bat` and `codesys_anywhere_daemon.py` in `.codesys-anywhere\bridge`.

If files are missing, use **Tools and settings → Advanced → Deploy Bridge…** and confirm both paths. For manual startup select **Copy Windows launcher path** in the same menu and paste it into Windows Explorer. Skip this step if Bridge is running. Automatic startup in Parallels requires a discoverable VM application and a working file association. Use the manual steps below if detection fails.

Open the workspace root. If you chose **Create and open in CODESYS**, let the first connection finish. Otherwise, click **Open CODESYS project** or run **CODESYS Anywhere: Connect Workspace**. The extension monitors the workspace while active. Bridge runs inside Windows CODESYS. Opening CODESYS from its desktop shortcut alone does not start the workspace Bridge.

| Starting point | Action |
| --- | --- |
| Windows or macOS with Parallels | Choose **Connect Workspace**. The **Open CODESYS project** button launches Interactive mode when offline. Answer any Windows device or library prompts. Headless remains available under **Tools and settings → Advanced → Launch Bridge**. Connect then opens the bound working copy. |
| Linux or another VM | Run `.codesys-anywhere\bridge\start_codesys_daemon.bat` in Windows, then choose **Connect Workspace** in VS Code. |
| Working copy already open, Bridge offline | In CODESYS use **Tools → Scripting → Execute Script File** and select `.codesys-anywhere\bridge\codesys_anywhere_daemon.py` under the workspace root. Paste the full Windows path if the folder is hidden. Then connect in VS Code. |

Keep one Bridge per workspace. **Launch Bridge** alone starts the service. **Connect Workspace** also opens the target and reconciles ST. Check the project name and object tree before editing. After the first successful export, open a mapped file under **Project objects** and check that its path is under the workspace source folder. Use separate workspaces for independent projects.

### Daily workflow

1. Save `src/**/*.st` in VS Code. The default debounce is 300 ms. An asterisk in CODESYS means the binary still needs saving.
2. Save the working copy in CODESYS with **Ctrl+S**. With **Auto Sync on Save** enabled, the extension checks for saves about every 2.5 seconds. Allow time for synchronization. If local ST buffers are unsaved, automatic pull waits. **Sync now** requests an explicit comparison with IDE memory.
3. After the first export you can edit locally without Windows. If VS Code was closed, save the working copy in CODESYS before exiting. When both sides are available, use **Connect Workspace** to reconcile changes. Review conflicts before continuing.
4. Use **Build and save** to rebuild the application or check library pool objects and save the working copy after a conflict-free check with zero errors. Review warnings in **Problems**. Failed builds can leave edits in IDE memory.

| Indicator or command | Meaning |
| --- | --- |
| Synced | ST and IDE memory agreed at the last sync. This alone does not save the binary or run a build. |
| Build / Check Project | Check the current IDE project and map diagnostics to ST. |
| Save CODESYS Project | Explicitly save the IDE project without requiring a successful build. |
| Git commit | Record your source changes independently of CODESYS. |

Auto-build and automatic binary saving are off by default. For a checked save, keep automatic binary saving off and use **Build and save**. Saving the original separately in CODESYS creates a different line of work.

### Switch branches, roll back or merge

Use Source Control in VS Code or your usual Git commands. With automatic sync enabled and the working copy connected, changes to existing ST files from a branch switch, checkout or revert sync after the file events settle. **Checking out an old commit can change the open IDE project.** Use a Git diff if you only want to read an earlier version.

- **Git conflicts** belong in Source Control. Resolve, save and stage the files, then finish the merge or continue the rebase. If CODESYS hasn't changed independently, the resolved ST goes straight to the IDE. A second review is only needed for a separate change that cannot be merged automatically.
- **Object changes** need a closer look. Choose **Review object changes** and check the branch and paths. A rename can delete and recreate an object with a new identifier. A changed plan requires fresh approval.
- **If the branch changes during an IDE write**, compare both sides under **Project checks** before retrying manually. The IDE may have received the request. When the extension detects the change on read-back it stops before writing that result back to disk or advancing the baseline.

Git only restores the files you track. Rolling back ST does not restore device settings, tasks, library parameters or the project binary. If automatic sync is off or file events were missed, choose **Sync now** after Git finishes.

A paused CLI operation exits with code 2. MCP reports `isError`. Check `gitPause.reason`. Only after a person approves all paths in `gitPause.review`, pass its `token` to `sync --review-token <token>` or the `reviewToken` argument of `codesys_sync`. This cannot bypass Git conflicts or PLC safeguards.

## Using the sidebar

Start with **Switch project** to choose a working copy. **Project objects** lets you find or create ST objects. Right-click a folder to create an object there and check both paths before confirming.

### Follow a save across editors

![A saved declaration is syncing to the open working copy](docs/media/sync-workbench.png)

1. Change `sampleCount` in `Main.st` from 12 to 16 and save. The center of the mark turns amber while changes are pending. The surrounding faces light up in sequence during sync.
2. A pulse on the line means the Bridge is responding. Check the status text for the result. **Sync now** compares saved ST with the open project on demand.
3. In CODESYS, change `delayMs` from 250 to 500 and save the project. With automatic sync enabled, the edit comes back to VS Code. Save any unsaved ST buffers first.
4. **Build and save** runs the CODESYS check and saves the working copy if there are no errors. A stale result belongs to an earlier state of the project.

### See exactly what changed

![The latest inbound entry opens a read-only diff of the delayMs declaration](docs/media/dual-rail-history.png)

1. Look under **Sync history**. VS Code is the left rail and CODESYS the right. The icons sit above their rails. A filled dot marks the source when known. The green and red counts show lines added and removed. Narrow sidebars show these counts when you expand an entry. Follow the arrow to the receiving side.
2. Hover over an entry for the time, change type, line counts and baseline ID. Expand it and select a file. In the example, the diff shows only the later change to `delayMs`.
3. Drag the divider above history to give the list more room. Double-click it to restore the default split.

The list draws from the last 60 private baseline commits touching the source directory. Only ST changes appear. Unsaved edits and unresolved conflicts that have not advanced the baseline have no entry. Use VS Code Source Control for your own commits.

New imports append missing rules for `/.codesys-anywhere/`, `/project/`, `.DS_Store` and `Thumbs.db`. For older standard workspaces use **Tools and settings → Advanced → Exclude runtime files locally**. This updates local Git exclusions and leaves tracked files alone. Existing ignore overrides still apply. Use **Show or hide runtime files** for the workspace Explorer preference. Imports seed this preference only if no `.vscode` folder exists.

## Status and conflict resolution

Use the **CODESYS Anywhere** sidebar for the object tree, sync and last build. Git Source Control keeps its own working tree. PENDING includes unsaved source edits. Save the source to sync it.

| Color | Meaning |
| --- | --- |
| ⚪ Gray | Missing or expired Bridge heartbeat, disconnected target or no build yet |
| 🔵 Cyan | Connecting, syncing or building |
| 🟢 Green | Online Bridge, synced baseline or clean build |
| 🟡 Yellow | Pending changes, stale build or warnings |
| 🟠 Orange | PLC logged in or login state unknown. Writes paused |
| 🔴 Red | Disconnected center light, conflict, wrong target, sync error or build failure |

The Bridge heartbeat expires after 8 seconds by default. The UI polls roughly every 2.5 seconds. Conflicts and last build results remain visible offline. SYNCED compares local source with the last sync baseline. If a save does not appear, check the target, Bridge version and unsaved buffers before using **Sync now**.

1. Non-overlapping changes merge automatically. Click a conflicted object or **Review conflicts**, then **Open Merge Editor**. The native three-way editor normally shows CODESYS on the left, local code on the right and the result below. Layout follows VS Code settings. If the internal merge command is unavailable, a two-pane diff opens with an editable result.
2. Review each change and save `result.st`. **0 conflicts remaining** means the draft is ready for review. You still need to apply it. Saving or closing the editor does not apply the draft. Keep `.codesys-anywhere/conflicts/` private because it contains source snapshots.
3. Click **Apply merge result** on the sidebar for a single ready draft, in the notification or in the conflict picker and confirm. If either side changed, sync and review again. **Keep VS Code version** and **Keep CODESYS version** select whole versions. Review deletion conflicts with **Compare versions**. If the IDE deleted the object, copy any needed local text outside src before accepting deletion and explicitly recreating the object.
4. Run **Build and save** to verify and persist the working copy.

## Recovery and upgrades

| Symptom | What to do |
| --- | --- |
| Bridge offline or empty object tree | Check Windows drive mapping, CODESYS profile and dependencies. Launch Bridge and use **Connect Workspace**. |
| Online PLC or unknown login state | Keep edits local. Confirm the active application is logged out and the online API works before retrying. The tools do not provide PLC login, download, start/stop, online change or variable writes. |
| Conflict | Inspect the local and IDE versions in the conflict diff. Resolve deliberately, sync and rebuild. |
| Wrong project or mismatched baseline | Stop. Preserve `src/` and the working copy. Reconnect to the expected project. For an inconsistent baseline, import the saved binary into a fresh workspace and compare the preserved edits. |
| Workspace busy | Wait for the other client. After a crash, inspect `.codesys-anywhere/operation.lock` and only remove a stale lock after confirming all writers have stopped. |
| Upgrading an older workspace | Save pending IDE edits, stop the old process, install the new VSIX and relaunch Bridge. For manual launch use **Tools and settings → Advanced → Deploy Bridge…** with the existing mapping before starting the new launcher. Keep the existing Git and metadata folders. |

Bridge uses a shared-file queue. Use a trusted private share and keep other users from writing to it. A workspace is not a complete CODESYS installation or a backup of every dependency.

## Inspect and diagnose

Open **Project checks → Project configuration** to see what the connected IDE can read. If you're trying to find out why a program runs, start with **Tasks and calls**. Pick a task and check its interval, priority, watchdog and program calls. Search for a name such as `Main` to narrow the current section.

![An example task with a 20 ms interval, a watchdog and a candidate ST file](docs/media/project-checks.png)

A candidate file has the same program name in the workspace map. If two applications both have a `Main`, check the full path in CODESYS. The match alone cannot tell you which code runs.

### Trace a variable

Who sets `Ready`? Place the cursor on its name in an ST file, open **Project checks → Trace variable**, choose **Upstream** and click **Trace**. If the name occurs in more than one scope, pick a declaration. Expand an assignment to see its inputs and branch conditions. **Open source** takes you to the line.

![An assignment to Ready with its inputs and branch condition](docs/media/variable-trace.png)

Choose **Downstream** to see what a change might affect, or **Reads and writes** to find individual references. Tracing works with Bridge offline. Save your edits first so the analysis sees them.

### Compare library parameters

Open the bound working copy in CODESYS with Bridge running. Under **Project checks → Library parameters**, enter a parameter or library name and click **Read parameters**. Here, two paths lead to the same version of `BusLib`, but one reports 8 channels and the other reports 2. Check both paths in Library Manager before relying on either value.

![Two references to the same library version report different values for Channels](docs/media/library-parameters.png)

### Other project checks

| Question | Where to look |
| --- | --- |
| Which compiler and defines does this project use? | **Project** shows the settings exposed by the IDE. |
| Which library does a placeholder reference? | **Libraries** preserves the original reference (including `#`), namespace and reported version. Expand a row for direct dependencies. A dash indicates a missing field. |
| Where is a channel connected? | Follow the device path through **Devices** and **Connectors**. |
| What is mapped to this address? | Search **I/O mappings** for a variable or IEC address. Expand a row for parameters with the same path. |
| Is this information complete? | Check the capture time, section status and read issues. Run the command again after changing anything in CODESYS. |

For a focused MCP request, call `codesys_inspect_project` with `{"section":"tasks","related":true,"query":"Main","limit":10}`. Use `page.nextOffset` as `offset` for the next page. Each call reads a fresh snapshot. Zero matches only describes the filter. Check the section status before concluding that a collection is empty.

Choose **Diagnose project** in CODESYS Anywhere or use the CLI command `diagnose` or MCP tool `codesys_diagnose_project`. Offline reports only cover the local workspace and previous build. With the matching Bridge, review direct library dependencies, version differences, tasks without listed calls, repeated IEC addresses and incomplete sections. These are review hints. Verify device scope and vendor settings in CODESYS before acting. Diagnosis never syncs, builds or saves.

Use `messages` to read the message categories exposed by the IDE. Precompile messages can differ from the last build. Script output may be unavailable. An empty result does not prove the project builds.

Use **Environment and compatibility** for prerequisites and **Compare ST on both sides** to compare saved ST, IDE text and the private Git baseline. Matching source does not certify device settings or machine behavior.

| CLI command | MCP tool |
| --- | --- |
| `diagnose` | `codesys_diagnose_project` |
| `messages` | `codesys_read_messages` |
| `capabilities` | `codesys_get_capabilities` |
| `integrity` | `codesys_check_integrity` |
| `inspect [section]` | `codesys_inspect_project` |

Use the CLI bundle below with `--workspace <dir> --json`. Sections include `project`, `libraries`, `tasks`, `devices`, `buses`, `parameters`, and `io`. The report covers accessible project references and direct dependencies, task calls, device paths, connectors and mapped channels. Parameter values are limited to selected numeric bus fields. Vendor-specific configuration and installed library inventory are outside this preview. Only `empty` confirms an empty exposed collection. Check `issues` and `manual` for partial, failed or unavailable reads. Make configuration changes in CODESYS and run Inspect again. Reports can contain paths, library names and I/O data. Review them before sharing with an AI service.

VS Code display language selects the main UI and reports. English is the fallback. Some prompts, technical fields and native diagnostics remain in their original language.

## CLI and AI tools

**You can run an agent or script without VS Code.** Install Git and Node.js 22 or newer on the client machine. Extract `codesys-anywhere-tools-*.zip` from [Releases](https://github.com/FreakLu/codesys-anywhere/releases). If it is unavailable, run `npm ci` and `npm run build` at the repository root and enter `packages/agent-tools/dist`. Keep `codesys-anywhere.cjs` beside `bridge-bundle/`. No Docker required.

Run `node codesys-anywhere.cjs help` in the extracted tools folder. You should see a list of commands. Keep this folder separate from the project. The CLI defaults to the current directory when you omit `--workspace`, so pass an explicit workspace in scripts.

### Start with a working copy

Run these examples from the tools directory. Replace `/work/Controller` with the absolute workspace path on the client. Use the same path twice on a single Windows PC, for example `D:/Projects/Controller`. Across systems, set `--win-path` to the same folder as seen from Windows.

Create a dedicated workspace and put a **saved copy** named `Controller.project` under `project/`. The CLI does not copy your original. Run this once for a new workspace. For an existing one, skip to the status check.

```sh
node codesys-anywhere.cjs init --workspace "/work/Controller" --win-path "Z:/Controller" --project project/Controller.project --json
```

`init` initializes Git and deploys Bridge. Follow the [Bridge instructions](#install-and-start-bridge) to run the Windows launcher. On Windows or a compatible Parallels setup you can instead run `node codesys-anywhere.cjs launch-daemon --workspace "/work/Controller" --json`. Start it only once.

Run the first line and check that `data.bridgeOnline` is `true`. Verify the target and safeguard unsaved edits. The second line opens the copy and exports ST or reconciles existing changes. Skip it for a read-only review of an already connected project.

```sh
node codesys-anywhere.cjs status --workspace "/work/Controller" --json
node codesys-anywhere.cjs open project/Controller.project --workspace "/work/Controller" --json
node codesys-anywhere.cjs list --workspace "/work/Controller" --json
node codesys-anywhere.cjs inspect tasks --workspace "/work/Controller" --json
```

After reviewing edits, run `node codesys-anywhere.cjs sync --build --save --workspace "/work/Controller" --json`. Check the result as well as the exit code. Code 0 means execution succeeded, 1 indicates an exception, and 2 indicates an unmet outcome such as queued changes, conflicts or a failed build. A successful status query can still report an offline Bridge.

**Check the target.** Compare `data.workspaceRoot` and `data.config.windowsWorkspacePath` in the status response. Once Bridge is online, verify `data.heartbeat.projectOpen` and `data.heartbeat.openProjectPath`. A configured filename alone does not prove that the IDE has it open. The object list can be empty before the first export.

Preserve both edits before resolving a conflict. CLI `resolve` requires either `--strategy accept-local` or `--strategy accept-remote`. Each replaces the entire object with the selected version. Use the VS Code merge editor for line-by-line review.

### Follow a signal through saved ST

Start with a variable that changed unexpectedly. Find its declaration, check the possible writers and follow the inputs upstream. Replace `Enable` and `Main.st` with your variable and file relative to the source directory. The first four commands work offline. The last two need the updated Bridge and the matching working copy open in Windows CODESYS.

```sh
node codesys-anywhere.cjs variables --query Enable --workspace "/work/Controller" --json
node codesys-anywhere.cjs references --variable Enable --scope Main.st --workspace "/work/Controller" --json
node codesys-anywhere.cjs trace --variable Enable --scope Main.st --direction upstream --depth 3 --workspace "/work/Controller" --json
node codesys-anywhere.cjs source --file Main.st --start 12 --limit 8 --workspace "/work/Controller" --json
node codesys-anywhere.cjs libraries --query Motion --workspace "/work/Controller" --json
node codesys-anywhere.cjs parameters --query Channels --workspace "/work/Controller" --json
```

With MCP, call `codesys_trace_signal` with `{"variable":"Enable","scope":"Main.st","depth":3,"limit":10}`. Check `inputs` for data and `guards` and `conditions` for interlocks. Use `downstream` to follow effects. For ambiguous names use the source-relative file as scope. Pass `nextOffset` back as `offset` for more results (25 by default, up to 100). Files and snapshots can change between pages.

| Question | CLI | MCP |
|---|---|---|
| Declarations, references and signals | `variables` / `references` / `trace` | `codesys_search_variables` / `codesys_find_references` / `codesys_trace_signal` |
| Source lines and calls | `source` / `calls --entry Main` | `codesys_read_source_range` / `codesys_get_call_chain` |
| Repeated AT addresses and library source defaults | `addresses` / `defaults` | `codesys_analyze_addresses` / `codesys_get_parameter_declarations` |
| IDE task entries and I/O | `execution` / `io` | `codesys_analyze_execution` / `codesys_trace_io` |
| IDE library paths and parameters | `libraries` / `parameters` | `codesys_get_library_tree` / `codesys_get_library_parameters` |
| CAN calls, protocol review and ST file differences | `can` / `frames --other /work/Rx` / `compare --other /work/Rx` | `codesys_analyze_can` / `codesys_compare_protocols` / `codesys_compare_projects` |
| Offline samples | `history --file sample.csv` | `codesys_query_history` |

**Checking library parameters** — Preserve edits and exit the old Bridge before upgrading. Run **Deploy Bridge** in the updated extension. Standalone users can verify the configured workspace and rerun `init --workspace "/work/Controller"` without path overrides to refresh bundled scripts. Restart Bridge in Windows. Compare each `chain`, version and `referenceValue`. Some hosts expose only names. Run `defaults` in an exported library workspace to inspect `parameterlist` declarations. Neither source establishes an override or a final compiled value.

#### Why are there two channel counts for the same library?

If channel four has gone quiet, check the library references alongside the receive logic. Try asking your agent:

> Use `codesys_get_library_parameters` to find `Channels`. Show the path, version and value of each reference. Then find where the receive variable is written and which conditions can skip the update.

In this fictional example, both paths resolve to the same version with different settings.

| Reference path | Version | Channels |
|---|---|---|
| Application → BusLib | 1.0 | 8 |
| Application → DeviceLib → BusLib | 1.0 | 2 |

MCP and the CLI flag differences in `valueReview` and preserve their paths in `references`. Check both paths in Library Manager. Reference order, nesting depth and a previously successful field configuration cannot establish which value this build used. When `compiledValuesVerified` is false, the compiled value remains unknown.

For `partial` coverage, read `issues`. Bridge reads direct references first, then walks dependencies by level, up to 8 levels, 256 references and 64 parameters per reference. If `referencesTruncated` or `valueReviewTruncated` is true, narrow the query and follow `nextOffset` through the detail rows. Paging cannot recover dependencies omitted by Bridge.

**Reading the results** — Static traces group members and indices under their root variable. Pointers, aliases, dynamic indices and external libraries can break a trace. Configured order cannot tell you the last writer in a scan. CAN review compares the current sender with another receiver workspace using common named arguments, literal IDs and explicit bit accesses in the same file. Check bus identity, whole-byte packing and vendor calls manually.

Place your own exports in `.codesys-anywhere/evidence/` inside the workspace. Use unquoted CSV with header `time,signal,value` or classic CAN log lines like `(1.25) can0 123#00FF` up to 4 MiB per file. Rows stay in file order. Blank samples remain unknown and numeric time differences keep their original unit. Use a trusted client for sensitive records.

### Connect an MCP client

Add this server to a stdio client. Adapt the outer key to your client and replace both paths with absolute paths. Forward slashes also work on Windows. In the extension, **Tools and settings → Copy MCP configuration** prepares the entry for you.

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

The client starts the server. Running `mcp` in a terminal waits for input over stdio without a menu. If your client cannot find Node, run `where.exe node` on Windows or `command -v node` on macOS or Linux. Use the full executable path for `command`, for example `C:/Program Files/nodejs/node.exe` on Windows.

Restart the client and look for `codesys_status` and `codesys_inspect_project`. Try this first request:

> Check the Bridge and project name. List the programs called by cyclic tasks and flag anything you could not read. Do not sync, edit or save.

The server also exposes write tools. For read-only access restrict the client tool list and require approval for changes. Review permissions before sending code or diagnostics to an AI provider. See the [agent skill](skills/codesys-anywhere/SKILL.md).

MIT © FreakLu. Git baseline and native XML work drew on research into [ArthurkaX/cds-text-sync](https://github.com/ArthurkaX/cds-text-sync). See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
