<p align="center"><img src="assets/brand/app-icon-256.png" width="104" alt="CODESYS Anywhere"></p>

# CODESYS Anywhere

English · [简体中文](README.zh-CN.md)

If you spend most of your day in VS Code but still need CODESYS to check your work, you can keep both editors open. Save a Structured Text file in VS Code and the change appears in the open CODESYS project. Edit it there, save the project, and the change comes back.

VS Code can run on Windows, macOS or Linux. The Bridge runs inside Windows CODESYS, where your project, device packages and compiler already live. The CLI and MCP server use the same sync engine.

[Install](#install-the-extension) · [Set up a workspace](#first-project) · [Edit and save](#connect-edit-and-save) · [Resolve conflicts](#status-and-conflict-resolution) · [Inspect a project](#inspect-and-diagnose) · [CLI and MCP](#cli-and-ai-tools)

![A variable changes in VS Code, a second change comes back from CODESYS, and the latest history entry opens a diff](docs/media/workflow.gif)

*An illustrated example with made-up data. Prefer still images? See [sync](docs/media/sync.png) and [history](docs/media/history.png).*

**Work on a copy.** The import wizard leaves the original where it is. Check the working copy before deciding whether to adopt it. This independent community project is unaffiliated with CODESYS Group.

## v0.5.5 · Project workspace and sync history

The status line answers two different questions. **Synced** means the ST matched at the last comparison. **Project unsaved** means the working copy still needs to be written to disk. Both can be true at once.

### What has been verified

- **SP15 testing** on macOS with VS Code, Parallels, Windows 11 and CODESYS V3.5 SP15 (3.5.15.0). The IDE remained interactive with Bridge running. Both save directions, automatic merging, conflict detection and applying a custom resolution to both editors passed.
- **Write support** is limited to detected 3.5.15.0 and the bundled simulator. Treat other versions as read-only. Native Windows end-to-end acceptance and Linux validation remain open.
- **Offline engineering only.** A logged-in or unknown PLC state blocks writes. The real IDE test was run while logged out. Hardware-connected login detection and machine behavior have not been verified.

## Install the extension

You need desktop VS Code 1.90 or later and Git on the editor computer. Run `git --version` in a new VS Code terminal. For two-way sync and compilation, have Windows CODESYS V3.5 SP15 (3.5.15.0) with scripting, device descriptions and project libraries available. For a VM or a second machine, choose a private folder that both systems can read and write.

**Already have a VSIX?** Skip the build. In VS Code, open **Extensions → … → Install from VSIX…** and choose `codesys-anywhere-0.5.5.vsix`. The extension includes the Bridge scripts. You don't need Node.js, Python or an MCP client for this installation.

**Starting from GitHub?** Check [Releases](https://github.com/FreakLu/codesys-anywhere/releases) for a `.vsix` attachment. If there isn't one, build from source with Git, Node.js 22 or newer and npm. The source ZIP itself cannot be installed in VS Code. If you already extracted the ZIP, open a terminal at the folder containing the root `package.json` and start at `npm ci`.

```sh
git clone https://github.com/FreakLu/codesys-anywhere.git
cd codesys-anywhere
npm ci
npm run build
npm run package:vsix
```

The package appears in the repository root. Install it as described above. If prompted, reload the window. In Extensions, search for `@installed CODESYS Anywhere`. You should see **CODESYS Anywhere** and its cube icon in the Activity Bar. If the icon is hidden, use the Command Palette and run **CODESYS Anywhere: Get Started**.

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

### Open the bound project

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

## Using the sidebar

Start with **Switch project** to choose a working copy. **Project objects** lets you find or create ST objects. Right-click a folder to create an object there and check both paths before confirming.

### Follow a save across editors

![A saved declaration is syncing to the open working copy](docs/media/sync.png)

1. Change `sampleCount` in `Main.st` from 12 to 16 and save. The center of the mark turns amber while changes are pending. The surrounding faces light up in sequence during sync.
2. A pulse on the line means the Bridge is responding. Check the status text for the result. **Sync now** compares saved ST with the open project on demand.
3. In CODESYS, change `delayMs` from 250 to 500 and save the project. With automatic sync enabled, the edit comes back to VS Code. Save any unsaved ST buffers first.
4. **Build and save** runs the CODESYS check and saves the working copy if there are no errors. A stale result belongs to an earlier state of the project.

### See exactly what changed

![The latest inbound entry opens a read-only diff of the delayMs declaration](docs/media/history.png)

1. Look under **Sync history**. VS Code is the left rail and CODESYS the right. The icons sit above their rails. A filled dot marks the source when known. The green and red counts show lines added and removed. Narrow sidebars show these counts when you expand an entry. Follow the arrow to the receiving side.
2. Hover over an entry for the time, change type, line counts and baseline ID. Expand it and select a file. In the example, the diff shows only the later change to `delayMs`.
3. Drag the divider above history to give the list more room. Double-click it to restore the default split.

The list draws from the last 60 private baseline commits touching the source directory. Only ST changes appear. Unsaved edits and unresolved conflicts that have not advanced the baseline have no entry. Use VS Code Source Control for your own commits.

New imports append missing rules for `/.codesys-anywhere/`, `/project/`, `.DS_Store` and `Thumbs.db`. For older standard workspaces use **Tools and settings → Advanced → Exclude runtime files locally**. This updates local Git exclusions and leaves tracked files alone. Existing ignore overrides still apply. Use **Show or hide runtime files** for the workspace Explorer preference. Imports seed this preference only if no `.vscode` folder exists.

## Status and conflict resolution

Use the **CODESYS Anywhere** sidebar for the object tree, sync and last build. Git Source Control keeps its own working tree. PENDING includes unsaved source edits. Save the source to sync it.

| Color | Meaning |
| --- | --- |
| Gray | Missing or expired Bridge heartbeat, disconnected target or no build yet |
| Cyan | Connecting, syncing or building |
| Green | Online Bridge, synced baseline or clean build |
| Yellow | Pending changes, stale build or warnings |
| Orange | PLC logged in or login state unknown. Writes paused |
| Red | Disconnected center light, conflict, wrong target, sync error or build failure |

The Bridge heartbeat expires after 8 seconds by default. The UI polls roughly every 2.5 seconds. Conflicts and last build results remain visible offline. SYNCED compares local source with the last sync baseline. If a save does not appear, check the target, Bridge version and unsaved buffers before using **Sync now**.

1. Non-overlapping changes merge automatically. Click a conflicted object or **Review conflicts**, then **Open Merge Editor**. The native three-way editor normally shows CODESYS on the left, local code on the right and the result below. Layout follows VS Code settings. If the internal merge command is unavailable, a two-pane diff opens with an editable result.
2. Review each change and save `result.st`. **0 conflicts remaining** means the draft is ready for review. You still need to apply it. Saving or closing the editor does not apply the draft. Keep `.codesys-anywhere/conflicts/` private because it contains source snapshots.
3. Click **Apply merge result** in the notification or conflict picker and confirm. If either side changed, sync and review again. **Keep VS Code version** and **Keep CODESYS version** select whole versions. Review deletion conflicts with **Compare versions**. If the IDE deleted the object, copy any needed local text outside src before accepting deletion and explicitly recreating the object.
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

Run these commands from the built tool repository, with the workspace path adjusted. Keep `bridge-bundle/` next to the CLI bundle.

```sh
node packages/agent-tools/dist/codesys-anywhere.cjs status --workspace "<workspace>" --json
node packages/agent-tools/dist/codesys-anywhere.cjs launch-daemon --workspace "<workspace>" --json
node packages/agent-tools/dist/codesys-anywhere.cjs open project/Controller.project --workspace "<workspace>" --json
node packages/agent-tools/dist/codesys-anywhere.cjs sync --build --save --workspace "<workspace>" --json
```

Check `data.bridgeOnline` and the target before opening. CLI exit codes are `0` for successful execution, `1` for an exception and `2` for an unsuccessful operation such as queued sync, conflict or build errors. A successful status query can report an offline bridge. Check `data.status` and `data.buildResult.errors` on a checked sync.

For AI agents choose **Tools and settings → Copy MCP configuration** or run the same bundle with `mcp --workspace "<workspace>"` over stdio. See the [agent skill](skills/codesys-anywhere/SKILL.md).

## Planned improvements

- Validate task calls, library resolution and device mappings against the SP15 editors. [See the verification plan](docs/ROADMAP.md).
- Verify the complete workflow with VS Code and CODESYS on the same Windows computer.
- Explore starting Bridge when a bound project opens directly in CODESYS.
- Improve MCP access to script output, Bridge logs and guidance for fixes that require the IDE.

## Development

After building from source, run the tests with `npm test`. Tests and the optional simulator require Python 3 on PATH as `python3`. Start the simulator separately with `npm run demo:mac`.

The demo runs a Python simulator. Open the printed folder in VS Code and keep the terminal running. In a simulated ST implementation, insert `@ERROR_C0046(Typo);` and run **Build and save** to exercise diagnostics. Remove the marker, check again, then stop the demo with Ctrl+C. A custom empty directory can be passed with `npm run demo:mac -- "<directory>"`.

Automated tests use synthetic fixtures and simulated runtimes. Earlier SP15 integration checks do not certify this build on every CODESYS service pack, controller, operating system or VM. Verify the installed version on a disposable copy before adopting a working project.

[Architecture](docs/ARCHITECTURE.md) · [Sync model](docs/SYNC_MODEL.md) · [Upstream research](docs/UPSTREAM.md) · [Roadmap](docs/ROADMAP.md)

MIT © FreakLu. Git baseline and native XML work drew on research into [ArthurkaX/cds-text-sync](https://github.com/ArthurkaX/cds-text-sync). See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
