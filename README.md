# CODESYS Anywhere

> **Modern Cross-Platform VS Code Extension & AI Agent Toolchain (MCP + CLI + Skill) for CODESYS V3.5.**
>
> **一核双端的现代化 CODESYS 开发底座：VS Code 保存即同步、Git 三方合并、编译报错直达编辑器；同时原生提供 MCP Server + JSON CLI + Agent Skill，让 AI Agent 直接打开工程并完成“编码 → 同步 → 真编译 → 修错”全自动闭环。**

[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8.svg)](LICENSE)

> **Disclaimer**: `CODESYS Anywhere` is an independent community open-source project and is not affiliated with, endorsed by, or an official product of CODESYS Group.

---

## Highlights

- **Dual-Frontend, Single Core ("一核双端")**:
  - **For Developers (`packages/vscode-extension`)**: Minimalist, geek-centric VS Code UI (abstract geometric iconography, zero legacy skeuomorphism, dark-adaptive telemetry panel), debounced `Cmd+S` / `Ctrl+S` auto-sync, inline conflict diffing, and CODESYS compiler diagnostics mapped directly to VS Code **Problems**.
  - **For AI Coding Agents (`packages/agent-tools` + `skills/codesys-anywhere`)**: Built-in **MCP Server** (`codesys-anywhere mcp`) and deterministic **`--json` CLI** (`codesys-anywhere <cmd> --json`) enabling Antigravity, Codex, Claude Code, and Cursor to autonomously **open/switch `.project` & `.library` files**, inspect POU graphs, create POUs/DUTs/GVLs/Actions, run real CODESYS builds, and fix compiler errors in a closed loop.
- **Direct Project Opening & One-Click VM Daemon Launch (`launch_daemon` + `open_project`)**: On macOS + Parallels Desktop (or native Windows), launch the Windows CODESYS V3.5 daemon in **1 click** (either interactive GUI mode or invisible `--noUI` headless compiler mode) and open/switch `.project` / `.library` targets straight from VS Code or AI Agent MCP tools without touching Windows menus.
- **SP15 – SP22+ Dual XML/ST Codec**: Native round-trip support for both CODESYS V3.5 **SP15** (`Array[@Name="TextLines"]`) and **SP16+** (`Single[@Name="TextBlobForSerialisation"]`), covering `.project` and `.library` targets.
- **Git-Isolated Three-Way Baseline**: Tracks common sync state in `refs/codesys-anywhere/base` via an ephemeral `GIT_INDEX_FILE` — never polluting `HEAD`, `.git/index`, or your commit log, while auto-merging non-overlapping edits via `git merge-file`.
- **Hard Physical-Safety Firewall**: Offline engineering operations (open, export, textual patch, object creation, rebuild/pool-check, backup & save) are strictly isolated from physical PLC actuation (`login`, `download`, `start`, `online_change` are physically excluded from the agent runtime, and live PLC online sessions automatically lock out writes).

---

## Monorepo Layout

```text
codesys-anywhere/
├── packages/
│   ├── core/               # @codesys-anywhere/core: XML/ST codec, Git 3-way baseline, FileQueueTransport, sync engine, diagnostics
│   ├── codesys-agent/      # IronPython 2.7 / Python 3 CODESYS daemon, WinForms UI timer, .bat launcher & MockCodesysRuntime
│   ├── agent-tools/        # @codesys-anywhere/agent-tools: stdio MCP Server + `--json` CLI for AI coding agents
│   └── vscode-extension/   # "CODESYS Anywhere" VS Code extension (Telemetry Webview, Abstract SVG Object Tree, Auto-Sync, VSIX)
├── skills/
│   └── codesys-anywhere/   # Ready-to-use SKILL.md for Antigravity, Codex, and Claude Code
├── docs/
│   ├── PRODUCT.md          # Product vision, UX philosophy & capability matrix
│   ├── ARCHITECTURE.md     # System topology, queue protocol & safety firewall
│   ├── SYNC_MODEL.md       # Git baseline (`refs/codesys-anywhere/base`), 3-way matrix & crash recovery
│   ├── UPSTREAM.md         # Upstream analysis (`ArthurkaX/cds-text-sync`) & SP15 quirks
│   └── ROADMAP.md          # V0.1 deliverables & V0.2+ expansion roadmap
├── LICENSE                 # MIT License (Copyright (c) 2026 FreakLu)
└── THIRD_PARTY_NOTICES.md  # Third-party attributions & upstream MIT license
```

## Quick Commands

```bash
# Install dependencies & build all workspace packages
npm install
npm run build

# Run full Python + TypeScript unit & cross-process E2E test suites
npm test

# Package installable VS Code extension (.vsix)
npm run package:vsix
```

## Documentation

- [Product Vision & Scope](docs/PRODUCT.md)
- [System Architecture](docs/ARCHITECTURE.md)
- [Git-Backed Synchronization Model](docs/SYNC_MODEL.md)
- [Upstream Research & Compatibility Matrix](docs/UPSTREAM.md)
- [Roadmap & Verification Matrix](docs/ROADMAP.md)
- [Agent & Contributor Guidelines](AGENTS.md)
- [AI Agent Skill (`SKILL.md`)](skills/codesys-anywhere/SKILL.md)

## Credits & License

Licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 FreakLu`).
Synchronization baseline concepts and CODESYS native XML compatibility build upon research and prior MIT-licensed work from [ArthurkaX/cds-text-sync](https://github.com/ArthurkaX/cds-text-sync); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for full details.
