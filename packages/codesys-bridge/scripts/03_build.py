# -*- coding: utf-8 -*-
"""One-shot CODESYS build / pool-check fallback script."""
from __future__ import print_function
import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

WORKSPACE_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
from scriptengine import projects, system, online  # type: ignore
from codesys_anywhere_bridge.bridge_core import CodesysBridge

agent = CodesysBridge(WORKSPACE_ROOT, projects, system, online_api=online)
res = agent.dispatch_request({"id": "oneshot-build", "action": "build", "params": {}})
print("[CODESYS Anywhere] Build result:", res)
