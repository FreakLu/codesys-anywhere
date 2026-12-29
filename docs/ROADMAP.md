# Product Roadmap & Verification Plan

## Current priorities after v0.5.5

1. **Check the configuration reader against SP15.** Compare task order, watchdog fields, effective library versions, connector paths and IEC mappings with the original IDE panels on isolated copies. Record coverage and gaps per section. Keep missing data distinct from a confirmed empty collection.
2. **Trace program context.** Follow each task into the correct application and its mapped ST objects. Current results are name candidates and direct dependencies. Verify ambiguous names, qualified calls, library placeholders and indirect dependencies before claiming reachability.
3. **Improve read-only diagnostics for people and agents.** Relate precompile messages to task scope, dependency evidence and the relevant manual IDE checks. Investigate script output and Bridge log coverage without exposing private configuration.
4. **Verify recovery and platforms.** Test interruption and reconnect, a native Windows setup, Linux clients and additional IDE versions. Keep IDE writes restricted to verified versions. Compare changes after reopening a copy, including unrelated ST and configuration.

The earlier milestones below are historical. TCP transport, automatic startup and additional object types remain separate proposals.

## V0.1 — Mac-First "One Core, Dual Frontends" Release (Completed)

### Milestone 0: Foundation & Monorepo Setup
- [x] MIT licensing, upstream `ArthurkaX/cds-text-sync` attribution, and architecture specs.
- [x] `npm` workspaces monorepo (`core`, `codesys-bridge`, `agent-tools`, `vscode-extension`) with `typescript`, `vitest`, `esbuild`, and `@vscode/vsce`.

### Milestone 1: `@codesys-anywhere/core`
- [x] Dual-format CODESYS Native XML ↔ `.st` Codec (SP15 `TextLines` + SP16+ `TextBlobForSerialisation`).
- [x] `GitBaselineStore` (`refs/codesys-anywhere/base` via ephemeral `GIT_INDEX_FILE`, partial baseline updates, `git merge-file` 3-way merge).
- [x] `FileQueueTransport` (shared-folder atomic spool, `macWorkspacePath` ↔ `windowsWorkspacePath` mapper, heartbeat monitor).
- [x] `ThreeWaySyncEngine` & `AutoSyncScheduler` (debounce, echo suppression, offline/PLC-online queue, conflict tracking).
- [x] `DiagnosticMapper` (CODESYS compiler/pool-check messages → exact `.st` file/line/column).

### Milestone 2: `packages/codesys-bridge` & Cross-Process E2E
- [x] IronPython 2.7 / Python 3 `bridge_core.py` supporting empty-window boot, **`open_project`**, `export_snapshot`, `apply_changes` (textual patch + POU/DUT/GVL/Action CRUD + read-back check), `.project` `rebuild()`, `.library` `check_all_pool_objects()`, `save_project`, rolling backups, and physical PLC safety firewall.
- [x] Persistent WinForms `Timer` daemon (`codesys_anywhere_daemon.py`), `start_codesys_daemon.bat` launcher, and one-shot scripts (`01_export.py`, `02_sync_once.py`, `03_build.py`).
- [x] High-fidelity `MockCodesysRuntime` (SP15 & SP16+, `projects.open()`, object CRUD, PLC-online lock, compiler diagnostics) + macOS TS↔Python cross-process E2E tests.

### Milestone 3: `@codesys-anywhere/agent-tools` & AI Agent Skill
- [x] Structured JSON CLI (`codesys-anywhere status|open|list|read|sync|create|delete|build|resolve|save --json`).
- [x] Standard stdio MCP Server (`codesys-anywhere mcp`) exposing 11 safe CODESYS engineering tools.
- [x] Ready-to-install `skills/codesys-anywhere/SKILL.md` + automated MCP/CLI E2E verification.

### Milestone 4: Modern Geek-Style VS Code Extension & `.vsix` Packaging
- [x] Abstract geometric vector icon suite (`activity-bar.svg`, dark/light POU glyphs, dark-neon `extension-icon.png` — zero legacy skeuomorphism).
- [x] Linear/Vercel-inspired dark-adaptive Telemetry & Quick-Action `WebviewView` + Minimalist Object Graph `TreeView` + Status Bar pills.
- [x] Auto-sync on `.st` save, `DiagnosticCollection` Problems integration, 3-way conflict resolution commands, and 1-click workspace initializer.
- [x] Torture-test regression suite + `codesys-anywhere-0.1.0.vsix` packaging & verification.

---

## V0.2+ — Future Expansion
- [ ] `TcpRpcTransport` (JSON-RPC 2.0 over TCP / SSH tunnel for non-shared-folder remote Windows workstations).
- [ ] Windows & Linux native host CI matrices and Parallels `prlctl exec` auto-wakeup integration.
- [ ] Nested `METHOD` / `PROPERTY` / `INTERFACE` granular node CRUD & CSV projections (`TextList` / `AlarmList`).
