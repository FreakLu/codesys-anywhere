# AGENTS.md — CODESYS Anywhere Engineering Guidelines

## 1. Mission & Architectural Invariants

`CODESYS Anywhere` provides a modern, cross-platform development frontend (VS Code Extension) and an AI-Agent-native engineering toolchain (MCP Server + JSON CLI + Agent Skill) for CODESYS V3.5 (SP15 through SP22+).

1. **One Core, Dual Frontends**:
   - `@codesys-anywhere/core` is strictly editor-agnostic and OS-agnostic (zero `vscode` or `.NET` dependencies).
   - `packages/vscode-extension` serves human developers with a minimalist, modern, geek-centric UI (abstract geometric vector icons, zero legacy CODESYS skeuomorphism).
   - `packages/agent-tools` + `skills/codesys-anywhere/SKILL.md` serve AI coding agents via deterministic `--json` CLI commands and an MCP stdio server.
2. **Never Corrupt User Data or Git History**:
   - Sync baselines live exclusively in `refs/codesys-anywhere/base` using a temporary `GIT_INDEX_FILE`. Never move `HEAD`, alter `.git/index`, or create commits on user branches.
   - Always verify IDE textual mutations via read-back before advancing an object's baseline.
3. **Hard Physical-Safety Firewall**:
   - `codesys-bridge` must **never** implement or expose `login`, `download`, `start`, `stop`, `reset`, `write_variable`, or `online_change` against physical PLCs.
   - When an engineer manually logs into a live PLC in CODESYS, `codesys-bridge` detects the online state and refuses mutating operations (`PLC_ONLINE`), causing the host sync scheduler to queue edits safely on disk.
4. **Strict IP & Clean-Room Hygiene**:
   - Never copy proprietary controller business code into this repository or test fixtures. Use only clean-room synthetic IEC 61131-3 / CODESYS XML fixtures.
   - Preserve MIT attribution in `THIRD_PARTY_NOTICES.md` and inside packaged `.vsix` distributions.

## 2. Verification Discipline

- Run `npm test` to execute both the Python `unittest` suite (`packages/codesys-bridge/tests`) and the TypeScript `vitest` unit + cross-process E2E suites (`packages/*/test/**/*.test.ts`).
- Clearly distinguish **offline/MockCodesysRuntime verification** on macOS/Linux CI from **live Windows CODESYS IDE verification**.

## 3. Git 提交

提交标题和正文均使用中文。保留 API、命令和项目名的原始拼写。

按功能分批本地提交，新增功能用 feat(scope)，测试后修复用 fix(scope)，说明中文。未经要求不推送。开发前查阅 docs/DELIVERY.md，更新验证范围，保持配置只读。
