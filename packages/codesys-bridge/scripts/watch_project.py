# -*- coding: utf-8 -*-
"""Manually run from the SP15 simulation IDE to select scalar variables for one 10 s capture.
Deploy alongside codesys_anywhere_bridge under .codesys-anywhere/bridge/.
Never launch from the normal daemon or a queue request.
"""
import os
import sys
from scriptengine import projects, system, online

folder = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, folder)
try:
    from codesys_anywhere_bridge.simulation import arm_simulation
    arm_simulation(os.path.join(os.path.dirname(folder), "project-watch"), projects, system, online, project_watch=True)
finally:
    sys.path.remove(folder)
