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
3. **PLC session and operation boundaries**
   - Development may cover login, read-only monitoring, program download and application start on physical PLCs. Keep unverified targets and capabilities disabled by default. Verify the selected project, application, target identity, session and supported version before each operation. Fail closed on missing or ambiguous evidence.
   - Login and monitoring must never implicitly download, perform an online change or start an application. Require separate, explicit operator authorization for each download and each start, bound to the target and program. An Agent request alone is not operator authorization.
   - Never write, prepare or force PLC variable values. Stop, reset and online change remain outside this scope. Keep ordinary source synchronization locked while online or when the online state is unknown.
   - Use offline fixtures or simulation for development. Physical tests require separate explicit approval. Record actual verification per target and version before enabling a capability.
4. **Strict IP & Clean-Room Hygiene**:
   - Never copy proprietary controller business code into this repository or test fixtures. Use only clean-room synthetic IEC 61131-3 / CODESYS XML fixtures.
   - Preserve MIT attribution in `THIRD_PARTY_NOTICES.md` and inside packaged `.vsix` distributions.

## 2. Verification Discipline

- Run `npm test` to execute both the Python `unittest` suite (`packages/codesys-bridge/tests`) and the TypeScript `vitest` unit + cross-process E2E suites (`packages/*/test/**/*.test.ts`).
- Clearly distinguish **offline/MockCodesysRuntime verification** on macOS/Linux CI from **live Windows CODESYS IDE verification**.

## 3. Git 提交

提交标题和正文均使用中文。保留 API、命令和项目名的原始拼写。

按功能分批本地提交，新增功能用 feat(scope)，测试后修复用 fix(scope)，说明中文。未经要求不推送。保持配置只读，清晰区分离线 mock 与 Windows 实机验证范围。
