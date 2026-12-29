# -*- coding: utf-8 -*-
"""One-shot queue processor fallback script (processes queued requests without keeping a background timer)."""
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
count = agent.process_pending_requests(max_requests=50)
print("[CODESYS Anywhere] Processed {0} request(s).".format(count))
