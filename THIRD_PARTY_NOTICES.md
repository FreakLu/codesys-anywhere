# Third-Party Notices

`CODESYS Anywhere` is an independent open-source project licensed under the MIT License (`Copyright (c) 2026 FreakLu`).

## Attribution & Upstream Reference

### ArthurkaX/cds-text-sync

- **Repository**: https://github.com/ArthurkaX/cds-text-sync
- **Reference Versions Studied**: `v3.4.1` (`5fd4ddc`) and `v4.1.7` (`d07be2d`)
- **Author**: Arthur (`ArthurkaX`)
- **License**: MIT License

#### Relationship & Scope Disclosure

1. **Architectural & Algorithmic Inspiration**:
   - Dedicated Git baseline reference (`refs/cts/base` / `refs/codesys-anywhere/base`) maintained via an isolated Git index without polluting user `HEAD` commits.
   - Object-granular three-way comparison (`baseline` vs `workspace` vs `IDE`) with post-write read-back verification and partial sync progression.
   - CODESYS native export XML (`TextLines` / `TextBlobForSerialisation`) declaration and implementation section extraction conventions.
2. **Independent Implementations in CODESYS Anywhere**:
   - Cross-platform VS Code extension (`CODESYS Anywhere for VS Code`) for macOS, Linux, and Windows.
   - Save-triggered debounced auto-sync scheduler, echo suppression, offline edit queue, and conflict resolution UI.
   - Cross-OS transport adapters (shared-directory atomic file-queue transport for VM/host setups such as macOS + Parallels/VMware, and TCP JSON-RPC transport for remote Windows hosts).
   - Universal IronPython 2.7 / Python 3 CODESYS Bridge supporting CODESYS V3.5 SP15 through SP22+ (including `.project` and `.library` pool checks).
3. **Bundled / Adapted Code Policy**:
   - Any code directly copied or adapted from `ArthurkaX/cds-text-sync` retains its original copyright notice and the full MIT license text below, including inside packaged `.vsix` distributions.

```text
MIT License

Copyright (c) 2026 Arthur

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
