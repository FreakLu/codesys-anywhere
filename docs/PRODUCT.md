# Product Specification — CODESYS Anywhere

## 1. Vision: Modernizing CODESYS for Developers & AI Coding Agents

`CODESYS Anywhere` decouples daily Structured Text (`.st`) engineering from the legacy Windows-only CODESYS IDE UI through a **single synchronization core** serving **two first-class frontends**:

1. **Human Frontend — Minimalist Geek-Style VS Code Extension**:
   - Press `Cmd+S` / `Ctrl+S` on `.st` files on macOS (or Windows/Linux) and changes sync automatically into CODESYS with read-back verification.
   - Clean, abstract geometric UI design inspired by modern developer tools (Linear, Raycast, Vercel) — completely divorced from legacy industrial skeuomorphism.
   - Compiler diagnostics from CODESYS `.project` rebuilds and `.library` pool checks map directly to VS Code's **Problems** panel.
2. **AI Agent Frontend — MCP Server + JSON CLI + Agent Skill**:
   - Allows AI coding agents (Antigravity, Codex, Claude Code, Cursor) to **directly open or switch `.project` / `.library` files** via the running CODESYS daemon (`codesys_open_project`), create/edit/delete POUs, GVLs, DUTs, and Actions, trigger **real CODESYS compilation** (`codesys_build`), and iterate autonomously until `0 errors`.
   - Protected by a **hard physical-safety firewall**: AI tools cannot log in to, download to, or start/stop physical PLC hardware.

## 2. V0.1 Scope Matrix (Mac-First + Shared-Folder Edition)

| Capability | V0.1 Deliverable |
|---|---|
| Host Platform Focus | macOS-first tested (cross-platform Node.js architecture ready for Windows/Linux) |
| CODESYS Backend | CODESYS V3.5 SP15 – SP22+ (`.project` & `.library`) |
| Direct Project Open/Switch | `open_project` via daemon (`projects.open(...)`) + `start_codesys_daemon.bat` cold-launcher |
| XML / ST Codec | Dual SP15 `Array[@Name="TextLines"]` & SP16+ `TextBlobForSerialisation` ↔ `.st` (`// --- implementation ---`) |
| Git Sync Baseline | `refs/codesys-anywhere/base` via isolated `GIT_INDEX_FILE` + `git merge-file` 3-way auto-merge |
| Transport | Shared-Folder Atomic File Queue (`macOS /Users/...` ↔ `Windows Z:\...` path mapping) |
| Object Lifecycle | Edit, create, delete `PROGRAM`, `FUNCTION_BLOCK`, `FUNCTION`, `DUT`, `GVL`, `Action`, Folders |
| VS Code UI | Minimalist abstract SVG icons, Geek Telemetry Webview panel, Object Graph TreeView, Status Bar, Problems, 3-Way Diff |
| AI Agent Toolchain | `codesys-anywhere mcp` (stdio MCP Server) + `codesys-anywhere <cmd> --json` CLI + `skills/codesys-anywhere/SKILL.md` |
| Physical PLC Safety | Hard exclusion of PLC login/download/start APIs + automatic `PLC_ONLINE` write lockout |
