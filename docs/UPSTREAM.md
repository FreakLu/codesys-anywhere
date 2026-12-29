# Upstream Analysis, Reuse Strategy & Compatibility Matrix

## 1. Upstream Baseline Studied

- **Project**: [`ArthurkaX/cds-text-sync`](https://github.com/ArthurkaX/cds-text-sync) (MIT License, `Copyright (c) 2026 Arthur`)
- **Versions Audited**:
  - `v3.4.1` (`5fd4ddc`): Python sync engine + IronPython IDE bridge (`ide_apply_patch.py`), validated in real cross-OS macOS + Parallels Windows CODESYS V3.5 **SP15** controller workflows.
  - `v4.1.7` (`d07be2d`): `.NET` (`netstandard2.0` / `net48`) core + Windows CLI + IDE Agent (`refs/cts/base` Git baseline, 3-way object sync, object CRUD), targeting Windows **SP16 / SP22**.

## 2. Capability Comparison & Reuse Boundaries

| Capability | Upstream `v3.4.1` / `v4.1.7` | `CODESYS Anywhere` Approach |
|---|---|---|
| Git baseline (`refs/.../base`) & 3-way object merge | Implemented in C# (`v4.1.7` `SyncBase.cs`) | Re-implemented natively in cross-platform TypeScript (`@codesys-anywhere/core`) using standard `git` plumbing commands so macOS/Linux/Windows VS Code needs zero `.NET` runtime |
| CODESYS V3.5 SP15 XML (`Array[@Name="TextLines"]`) | `v3.4.1` importer expected `TextBlobForSerialisation`; `v4.1.7` targets SP16+ | Built-in dual-format XML codec supporting both SP15 `TextLines` and SP16–SP22+ `TextBlobForSerialisation` out of the box |
| Library projects (`.library`) | `check_all_pool_objects()` supported in CODESYS Scripting API | First-class support for both `.project` (`active_application.rebuild()`) and `.library` (`project.check_all_pool_objects()`) |
| Cross-OS Transport (Mac/Linux ↔ Windows VM/Remote) | `v4.1.7` uses Windows local Named Pipes | Pluggable `FileQueueTransport` (shared folder atomic spool with path mapping) + `TcpRpcTransport` (network JSON-RPC) |
| Save-to-Auto-Sync & Offline Queue | Manual CLI / daemon invocation | Native VS Code `onDidSaveTextDocument` scheduler, debounce, offline queue, and visual 3-way conflict UI |
| ST Syntax Highlighting / Completion | Covered by `Serhioromano.vscode-st`, `ControlForge`, `STLens` | Ships lightweight `.st` fallback grammar while interoperating cleanly with existing ST language extensions |

## 3. Known CODESYS V3.5 SP15 Technical Quirks Addressed

1. **Line-Array vs. Text-Blob Serialization**: SP15 `export_native` serializes ST sections as `<Array Name="TextLines">` rather than `<Single Name="TextBlobForSerialisation">`. Both representations must round-trip losslessly without altering line endings or trailing whitespace.
2. **IDE Enumeration vs. Native Export Scope**: `project.get_children(recursive=True)` includes internal/implicit IDE nodes not emitted by `export_native`. Structural diffing must compare normalized exported object inventories rather than raw `get_children` counts.
3. **Textual Mutation vs. Native Import**: Updating existing ST declarations/implementations via `obj.textual_declaration.replace(...)` / `obj.textual_implementation.replace(...)` preserves internal CODESYS metadata and avoids destructive GUID replacement; `import_native` is reserved strictly for controlled structural object creation when direct `create_*` ScriptingEngine APIs do not cover an object kind.
4. **Online Login Guard**: CODESYS rejects or destabilizes script edits while logged into a live PLC. The bridge checks online application states before mutating objects and returns a structured `PLC_ONLINE` status so VS Code queues edits gracefully.
