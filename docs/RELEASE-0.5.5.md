# CODESYS Anywhere 0.5.5

Edit ST in VS Code, trace a program back to its CODESYS task and check changes with the project's Windows compiler. If you prefer a terminal or an AI client, the standalone tools run without VS Code.

## Choose a download

- **VS Code** — install `codesys-anywhere-0.5.5.vsix` with **Extensions → … → Install from VSIX…**. Install Git on the editor machine.
- **MCP and CLI** — extract `codesys-anywhere-tools-0.5.5.zip` and keep the Bridge bundle beside the CLI. Install Git and Node.js 22 or later. Run `node codesys-anywhere.cjs help` from the extracted folder.
- Both packages include the Windows Bridge scripts. The source archive is for building from source. Each downloadable package has a matching SHA-256 file.

[Setup and examples](https://github.com/FreakLu/codesys-anywhere/blob/v0.5.5/README.md) · [中文指南](https://github.com/FreakLu/codesys-anywhere/blob/v0.5.5/README.zh-CN.md)

## Highlights

- Import an independent working copy, browse project objects and see which edits are pending.
- Review changes in a two-track sync history and open a read-only diff.
- Resolve overlapping edits in the merge editor. Save the draft, then confirm **Apply merge result**.
- Inspect tasks, calls, library references and available device metadata from the sidebar or MCP.

## Before you start

Use an offline working copy. Live IDE checks used CODESYS V3.5 SP15 (3.5.15.0) in Windows 11 ARM64 with a Parallels share, with VS Code running on macOS or in Windows. Linux ARM64 was tested with the simulator. Other IDE builds are read-only. Hardware login detection has not been tested with a physical PLC. No PLC control or deployment is provided.

If Git blocks a shared folder, verify the owner and the exact network path before trusting a single repository. For slower shares, check the Bridge status before starting another instance.
