# -*- coding: utf-8 -*-
"""Run once in a manually logged in, running SP15 simulation."""
import os
import sys
from scriptengine import projects, system, online

folder = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, folder)
try:
    from codesys_anywhere_bridge.resident import start
    start(os.path.join(os.path.dirname(folder), "resident-watch"), projects, system, online)
finally:
    sys.path.remove(folder)
