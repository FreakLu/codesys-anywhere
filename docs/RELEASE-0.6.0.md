# CODESYS Anywhere 0.6.0 — Offline project analysis

Follow a signal through saved Structured Text, inspect possible writers and interlocks, and open the relevant lines without sending a whole project to an agent. The standalone CLI and MCP server share 15 new read-only queries.

- Review task entry points, I/O mappings and nested library references with the updated Windows Bridge.
- Compare saved ST trees and review simple named CAN calls across two workspaces.
- Inspect local parameter declarations and user-supplied CSV or classic CAN logs offline.

Install the VSIX or unpack the standalone tools ZIP. Follow the [setup guide](../README.md) to refresh the workspace Bridge before requesting library details. Keep your existing working copy and preserve unsaved edits.

Static matches are candidates. Library value availability varies by ScriptEngine. Compiled parameter values and live controller state are not verified. No controller operation is included.
