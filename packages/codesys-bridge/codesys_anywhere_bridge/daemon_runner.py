# -*- coding: utf-8 -*-
"""
daemon_runner.py - Persistent non-blocking daemon runner for CODESYS IDE (WinForms Timer on UI thread)
and standalone CPython / MockCodesysRuntime CLI runner for cross-process E2E tests.
"""
from __future__ import print_function

import argparse
import os
import signal
import sys
import time

from .bridge_core import CodesysBridge


APPDOMAIN_SLOT = "codesys-anywhere.daemon.state"
_FALLBACK_ANCHOR = {}


def _get_anchor_dict():
    if sys.platform == "cli":
        try:
            import System

            domain = System.AppDomain.CurrentDomain
            existing = domain.GetData(APPDOMAIN_SLOT)
            if isinstance(existing, dict):
                return existing
            fresh = {}
            domain.SetData(APPDOMAIN_SLOT, fresh)
            return fresh
        except Exception:
            pass
    return _FALLBACK_ANCHOR


def stop_codesys_ui_daemon():
    state = _get_anchor_dict()
    state["running"] = False
    old_timer = state.get("timer")
    if old_timer is not None:
        try:
            old_timer.Stop()
            old_timer.Dispose()
        except Exception:
            pass
        state["timer"] = None


def _serve_script_context(agent, state, generation, delay, poll_ms):
    # SP15 needs an active ScriptEngine execution stack for its online status API.
    # system.delay pumps the IDE message loop. Never call system.exit in a GUI session.
    from .bridge_core import read_json_file
    ctl_path = os.path.join(agent.transport_dir, "daemon-control.json")
    try:
        while state.get("running") and state.get("generation") == generation:
            if os.path.isfile(ctl_path) and read_json_file(ctl_path).get("shutdown"):
                os.remove(ctl_path)
                break
            agent.process_pending_requests(max_requests=5)
            delay(max(100, int(poll_ms)))
    finally:
        if state.get("generation") == generation:
            state["running"] = False


def start_codesys_ui_daemon(workspace_root, projects_api, system_api, online_api=None, pou_type_enum=None, poll_ms=120):
    """
    Starts (or hot-restarts) the background CODESYS Anywhere queue listener marshaled onto
    the CODESYS main WinForms UI thread so projects/system calls never cross thread boundaries.
    """
    stop_codesys_ui_daemon()
    agent = CodesysBridge(
        workspace_root=workspace_root,
        projects_api=projects_api,
        system_api=system_api,
        online_api=online_api,
        pou_type_enum=pou_type_enum,
    )
    agent.write_heartbeat()

    state = _get_anchor_dict()
    gen = int(state.get("generation", 0)) + 1
    state["generation"] = gen
    state["running"] = True
    state["busy"] = False
    state["agent"] = agent
    state["workspace_root"] = workspace_root

    if sys.platform == "cli":
        ui_present = bool(getattr(system_api, "ui_present", True))
        if ui_present and agent._ide_version().startswith("3.5.15."):
            print("[CODESYS Anywhere] SP15 Bridge active. Stop Script ends the Bridge.")
            _serve_script_context(agent, state, gen, system_api.delay, poll_ms)
            return agent
        if not ui_present:
            # Headless (--noUI) CODESYS.exe mode: keep process alive in main script thread!
            ctl_path = os.path.join(agent.transport_dir, "daemon-control.json")
            print("[CODESYS Anywhere] Headless (--noUI) daemon active on workspace: {0}".format(workspace_root))
            delay_fn = getattr(system_api, "delay", None)
            while state.get("running") and state.get("generation") == gen:
                if os.path.isfile(ctl_path):
                    try:
                        from .bridge_core import read_json_file

                        ctl = read_json_file(ctl_path)
                        if ctl.get("shutdown"):
                            try:
                                os.remove(ctl_path)
                            except Exception:
                                pass
                            break
                    except Exception:
                        pass
                try:
                    agent.process_pending_requests(max_requests=5)
                except Exception as err:
                    print("[CODESYS Anywhere] Headless tick error: {0}".format(err))
                if hasattr(delay_fn, "__call__"):
                    delay_fn(max(40, int(poll_ms)))
                else:
                    time.sleep(max(0.04, int(poll_ms) / 1000.0))
            try:
                exit_fn = getattr(system_api, "exit", None)
                if hasattr(exit_fn, "__call__"):
                    exit_fn(0)
            except Exception:
                pass
            return agent

        import clr

        clr.AddReference("System.Windows.Forms")
        from System.Windows.Forms import Timer

        timer = Timer()
        timer.Interval = max(40, int(poll_ms))

        def _on_tick(_sender, _args):
            if not state.get("running") or state.get("generation") != gen:
                try:
                    timer.Stop()
                    timer.Dispose()
                except Exception:
                    pass
                return
            if state.get("busy"):
                return
            state["busy"] = True
            try:
                agent.process_pending_requests(max_requests=5)
            except Exception as err:
                print("[CODESYS Anywhere] Daemon tick error: {0}".format(err))
            finally:
                state["busy"] = False

        timer.Tick += _on_tick
        state["timer"] = timer
        timer.Start()
        print("[CODESYS Anywhere] UI-thread daemon active on workspace: {0}".format(workspace_root))
        return agent

    return agent


def run_mock_daemon_cli(argv=None):
    from .mock_runtime import MockCodesysRuntime
    parser = argparse.ArgumentParser(description="Run CODESYS Bridge against MockCodesysRuntime")
    parser.add_argument("--workspace", required=True, help="Workspace root directory")
    parser.add_argument("--project", default="", help="Optional initial .project or .library to open")
    parser.add_argument("--format", default="sp15_lines", choices=("sp15_lines", "sp16_blob"))
    parser.add_argument("--poll-ms", type=int, default=30)
    args = parser.parse_args(argv)

    runtime = MockCodesysRuntime(xml_format=args.format)
    if args.project and os.path.isfile(args.project):
        runtime.projects.open(args.project)

    agent = CodesysBridge(
        workspace_root=args.workspace,
        projects_api=runtime.projects,
        system_api=runtime.system,
        online_api=runtime.online,
        pou_type_enum=runtime.PouType,
    )

    running = [True]

    def _stop(_sig, _frame):
        running[0] = False

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    # Control file allowing E2E tests to toggle simulated PLC online lock dynamically!
    ctl_path = os.path.join(agent.transport_dir, "mock-control.json")

    while running[0]:
        if os.path.isfile(ctl_path):
            try:
                from .bridge_core import read_json_file

                ctl = read_json_file(ctl_path)
                if "plcOnline" in ctl:
                    runtime.plc_online = bool(ctl["plcOnline"])
                if ctl.get("shutdown"):
                    break
            except Exception:
                pass
        agent.process_pending_requests(max_requests=10)
        time.sleep(max(0.01, args.poll_ms / 1000.0))


if __name__ == "__main__":
    run_mock_daemon_cli()
