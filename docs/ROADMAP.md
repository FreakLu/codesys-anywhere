# Product Roadmap & Verification Plan

## V0.1 — Mac-First "One Core, Dual Frontends" Release (Current)

### Milestone 0: Foundation & Monorepo Setup
- [x] MIT licensing, upstream `ArthurkaX/cds-text-sync` attribution, and architecture specs.
- [x] `npm` workspaces monorepo (`core`, `codesys-agent`, `agent-tools`, `vscode-extension`) with `typescript`, `vitest`, `esbuild`, and `@vscode/vsce`.

### Milestone 1: `@codesys-anywhere/core`
- [ ] Dual-format CODESYS Native XML ↔ `.st` Codec (SP15 `TextLines` + SP16+ `TextBlobForSerialisation`).
- [ ] `GitBaselineStore` (`refs/codesys-anywhere/base` via ephemeral `GIT_INDEX_FILE`, partial baseline updates, `git merge-file` 3-way merge).
- [ ] `FileQueueTransport` (shared-folder atomic spool, `macWorkspacePath` ↔ `windowsWorkspacePath` mapper, heartbeat monitor).
- [ ] `ThreeWaySyncEngine` & `AutoSyncScheduler` (debounce, echo suppression, offline/PLC-online queue, conflict tracking).
- [ ] `DiagnosticMapper` (CODESYS compiler/pool-check messages → exact `.st` file/line/column).

### Milestone 2: `packages/codesys-agent` & Cross-Process E2E
- [ ] IronPython 2.7 / Python 3 `agent_core.py` supporting empty-window boot, **`open_project`**, `export_snapshot`, `apply_changes` (textual patch + POU/DUT/GVL/Action CRUD + read-back check), `.project` `rebuild()`, `.library` `check_all_pool_objects()`, `save_project`, rolling backups, and physical PLC safety firewall.
- [ ] Persistent WinForms `Timer` daemon (`codesys_anywhere_daemon.py`), `start_codesys_daemon.bat` launcher, and one-shot scripts (`01_export.py`, `02_sync_once.py`, `03_build.py`).
- [ ] High-fidelity `MockCodesysRuntime` (SP15 & SP16+, `projects.open()`, object CRUD, PLC-online lock, compiler diagnostics) + macOS TS↔Python cross-process E2E tests.

### Milestone 3: `@codesys-anywhere/agent-tools` & AI Agent Skill
- [ ] Structured JSON CLI (`codesys-anywhere status|open|list|sync|create|delete|build|resolve|save --json`).
- [ ] Standard stdio MCP Server (`codesys-anywhere mcp`) exposing 9 safe CODESYS engineering tools.
- [ ] Ready-to-install `skills/codesys-anywhere/SKILL.md` + automated MCP/CLI E2E verification.

### Milestone 4: Modern Geek-Style VS Code Extension & `.vsix` Packaging
- [ ] Abstract geometric vector icon suite (`activity-bar.svg`, dark/light POU glyphs, dark-neon `extension-icon.png` — zero legacy skeuomorphism).
- [ ] Linear/Vercel-inspired dark-adaptive Telemetry & Quick-Action `WebviewView` + Minimalist Object Graph `TreeView` + Status Bar pills.
- [ ] Auto-sync on `.st` save, `DiagnosticCollection` Problems integration, 3-way conflict resolution commands, and 1-click workspace initializer.
- [ ] Torture-test regression suite + `codesys-anywhere-0.1.0.vsix` packaging & verification.

---

## V0.2+ — Future Expansion
- [ ] `TcpRpcTransport` (JSON-RPC 2.0 over TCP / SSH tunnel for non-shared-folder remote Windows workstations).
- [ ] Windows & Linux native host CI matrices and Parallels `prlctl exec` auto-wakeup integration.
- [ ] Nested `METHOD` / `PROPERTY` / `INTERFACE` granular node CRUD & CSV projections (`TextList` / `AlarmList`).
