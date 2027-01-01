# -*- coding: utf-8 -*-
"""
codesys_anywhere_daemon.py — Deploy inside `<workspace>/.codesys-anywhere/bridge/`
and execute via CODESYS `Tools -> Scripting -> Execute Script File` or `start_codesys_daemon.bat`.

Supports starting even when NO project is open yet in CODESYS (`projects.primary` is None),
allowing VS Code or AI Agents (MCP/CLI) to directly open/switch `.project` and `.library` files!
"""
from __future__ import print_function

import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
# A reused IDE can return to workspace A after loading B. Clearing the
# module cache alone would still import B first if A remained behind it.
if SCRIPT_DIR in sys.path:
    sys.path.remove(SCRIPT_DIR)
sys.path.insert(0, SCRIPT_DIR)

# Default workspace root when deployed at <workspace>/.codesys-anywhere/bridge/codesys_anywhere_daemon.py
WORKSPACE_ROOT = os.environ.get(
    "CODESYS_ANYWHERE_WORKSPACE",
    os.path.abspath(os.path.join(SCRIPT_DIR, "..", "..")),
)

from scriptengine import projects, system  # type: ignore

try:
    from scriptengine import online as _online  # type: ignore
except Exception:
    _online = globals().get("online")

try:
    from scriptengine import PouType as _pou_type  # type: ignore
except Exception:
    _pou_type = None

# A running IDE may still cache the previous Bridge after an extension update.
for module_name in list(sys.modules):
    if module_name == "codesys_anywhere_bridge" or module_name.startswith("codesys_anywhere_bridge."):
        del sys.modules[module_name]

from codesys_anywhere_bridge.daemon_runner import start_codesys_ui_daemon

start_codesys_ui_daemon(
    workspace_root=WORKSPACE_ROOT,
    projects_api=projects,
    system_api=system,
    online_api=_online,
    pou_type_enum=_pou_type,
    poll_ms=120,
)
