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

from .bridge_core import AgentError, CodesysBridge


def _accept_initial_open(agent):
    """Serve the connecting client's first request on the SP15 script stack."""
    if agent._primary_project() is not None:
        return
    # Publish readiness before the host can send its normal, validated open_project.
    # Avoid opening anything on our own or repeating a failed request.
    agent.write_heartbeat()
    delay = getattr(agent.system, "delay", None)
    for tick in range(30):
        if any(name.startswith("req-") and name.endswith(".json")
               for name in os.listdir(agent.requests_dir)):
            agent.process_pending_requests(max_requests=1)
            if agent._primary_project() is not None:
                return
        if not hasattr(delay, "__call__"):
            return
        delay(100)
        if agent._primary_project() is not None:
            return
        if tick % 10 == 9:
            agent.write_heartbeat()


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
    stop_dialogs = state.pop("stop_dialogs", None)
    if stop_dialogs:
        stop_dialogs()
    stop_watch = state.pop("stop_watch", None)
    if stop_watch:
        stop_watch()
    access = getattr(state.get("agent"), "online_access", None)
    if access is not None:
        access.close()
    session = getattr(state.get("agent"), "simulation_session", None)
    if session is not None and hasattr(session, "close"):
        session.close()
    old_timer = state.get("timer")
    if old_timer is not None:
        try:
            old_timer.Stop()
            old_timer.Dispose()
        except Exception:
            pass
        state["timer"] = None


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
    gui = sys.platform == "cli" and bool(getattr(system_api, "ui_present", True))
    state = _get_anchor_dict()
    if gui:
        try:
            from .dialog_worker import start as start_dialogs
            state["stop_dialogs"] = start_dialogs(agent)
        except Exception as exc:
            print("[CODESYS Anywhere] Dialog monitor unavailable: " + type(exc).__name__)
    from .online_access import OnlineAccess, supported_version
    # A WinForms tick has no ScriptEngine stack on SP18. Query the validated
    # manager even when a missing route or unsaved conversion blocks monitoring.
    agent.use_sp15_manager = gui and supported_version(agent._ide_version())
    if agent.use_sp15_manager and online_api is not None:
        import uuid

        initializing = True

        def prepare_watch():
            from .resident import start
            folder = os.path.join(agent.meta_dir, "resident-watch")
            owner = agent.simulation_session
            access = agent.online_access
            # Unverified IDE versions and physical targets require an approved reader.
            if access and (access.device or owner is None):
                access.check_read()
                handle = access.handle
            else:
                access = None
                handle = None if initializing and owner.handle is None else owner.watch_handle()
            session, stop_watch = start(folder, projects_api, system_api, online_api, handle, access)
            state["stop_watch"] = stop_watch
            return {"session": session}

        from .simulation_session import SimulationSession
        if agent._sp15_compatible():
            agent.simulation_session = SimulationSession(agent, state)
        try:
            _accept_initial_open(agent)
            if agent.simulation_session:
                agent.simulation_session.prime()
        except AgentError:
            # An empty IDE or a non-simulation workspace can still use the normal Bridge.
            pass
        except Exception as err:
            print("[CODESYS Anywhere] Simulation handle unavailable: " + type(err).__name__)
        try:
            agent.online_access = OnlineAccess(agent, state, prepare_device=True)
        except AgentError as err:
            agent.online_issue = err.code
        except Exception:
            agent.online_issue = "ONLINE_API_UNAVAILABLE"
        if agent.simulation_session or agent.online_access:
            agent.watch_launcher = prepare_watch
            agent.watch_ticket = str(uuid.uuid4())
    elif gui:
        agent.online_issue = "ONLINE_VERSION_UNVERIFIED"
    status = agent.write_heartbeat()
    # SP15 can require the initial online handle to be created inside ScriptEngine.
    # Validate the simulation before opening it. No values are read until subscribed.
    if (agent.watch_launcher and not (agent.online_access and agent.online_access.device)
            and status["projectKind"] == "project" and
            status["plcOnline"] is True and status["projectDirty"] is False):
        try:
            agent._launch_watch()
        except AgentError:
            # An unavailable simulation must not prevent ordinary Bridge operations.
            # The next explicit request can retry after login or a project change.
            pass

    initializing = False
    gen = int(state.get("generation", 0)) + 1
    state["generation"] = gen
    state["running"] = True
    state["busy"] = False
    state["agent"] = agent
    state["workspace_root"] = workspace_root

    if sys.platform == "cli":
        if not gui:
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

        from .bridge_core import read_json_file
        ctl_path = os.path.join(agent.transport_dir, "daemon-control.json")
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
                if os.path.isfile(ctl_path) and read_json_file(ctl_path).get("shutdown"):
                    stop_codesys_ui_daemon()
                    os.remove(ctl_path)
                    return
                agent.process_pending_requests(max_requests=1)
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
