# -*- coding: utf-8 -*-
"""One-shot CODESYS snapshot export fallback script."""
from __future__ import print_function
import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

WORKSPACE_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
from scriptengine import projects, system  # type: ignore
from codesys_anywhere_agent.agent_core import CodesysAnywhereAgent

agent = CodesysAnywhereAgent(WORKSPACE_ROOT, projects, system)
res = agent.dispatch_request({"id": "oneshot-export", "action": "export_snapshot", "params": {}})
print("[CODESYS Anywhere] Export result:", res)
