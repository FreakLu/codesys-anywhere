# -*- coding: utf-8 -*-
"""
daemon_runner.py - Persistent non-blocking daemon runner for CODESYS IDE (WinForms Timer on UI thread)
and standalone CPython / MockCodesysRuntime CLI runner for cross-process E2E tests.
"""
from __future__ import print_function

import argparse
import hashlib
import json
import uuid
import os
import re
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
        # The empty-window startup handshake can publish a heartbeat immediately.
        _enable_reload(agent)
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
        initializing = True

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
            _bind_watch(agent, state, lambda: initializing)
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

        state["timer"] = _start_timer(agent, state, gen, poll_ms)
        print("[CODESYS Anywhere] UI-thread daemon active on workspace: {0}".format(workspace_root))

    return agent


def _bind_watch(agent, state, initializing):
    projects_api, system_api, online_api = agent.projects, agent.system, agent.online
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
            handle = None if initializing() and owner.handle is None else owner.watch_handle()
        session, stop_watch = start(folder, projects_api, system_api, online_api, handle, access)
        state["stop_watch"] = stop_watch
        return {"session": session}

    agent.watch_launcher = prepare_watch
    agent.watch_ticket = str(uuid.uuid4())


def _start_timer(agent, state, gen, poll_ms):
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
            if not _reload_tick(agent, state, poll_ms):
                agent.process_pending_requests(max_requests=1)
        except Exception as err:
            print("[CODESYS Anywhere] Daemon tick error: {0}".format(err))
        finally:
            state["busy"] = False

    timer.Tick += _on_tick
    try:
        timer.Start()
    except Exception:
        timer.Dispose()
        raise
    return timer


def _enable_reload(agent):
    # Pin the deployer's public key only at trusted IDE startup, never from an RPC.
    root = os.path.join(agent.meta_dir, "bridge")
    if os.path.normcase(os.path.abspath(os.path.dirname(os.path.dirname(__file__)))) != os.path.normcase(root):
        return
    try:
        with open(os.path.join(root, "reload-public.xml"), "rb") as key:
            public = key.read(2048)
        if not public.startswith(b"<RSAKeyValue>"):
            return
        agent.reload_key = public.decode("ascii")
        agent.reload_status = dict(instance=uuid.uuid4().hex, key=hashlib.sha256(public).hexdigest(), phase="idle")
    except (IOError, OSError, ValueError):
        pass


def _idle_identity(agent, state):
    beat = agent.build_status_payload()
    pending = getattr(agent.simulation_session, "pending", None)
    # A resident reader can close itself after an external logout. Its old
    # cleanup callback is not evidence of a running timer.
    watching = state.get("stop_watch")
    if sys.platform == "cli":
        import System
        watching = System.AppDomain.CurrentDomain.GetData("codesys-anywhere.simulation.timer") is not None
        if not watching and beat["plcOnline"] is False:
            state.pop("stop_watch", None)
    if (beat["plcOnline"] is not False or beat["projectActivity"] or beat["projectDirty"] is not False
            or beat["watchSession"] or watching
            or getattr(agent.online_access, "form", None) is not None
            or getattr(agent.online_access, "prompt", None) is not None
            or (pending and time.time() - pending[1] <= 5)
            or any(n.startswith("req-") and n.endswith(".json") for n in os.listdir(agent.requests_dir))):
        return None
    return (beat["openProjectPath"], beat["projectSaveStamp"], beat["codesysVersion"])


def _verify_signature(public, body, signature):
    from System import Convert
    from System.Text import Encoding
    from System.Security.Cryptography import RSACryptoServiceProvider, CspParameters
    # Use the Windows RSA/AES provider with SHA-256, including on .NET Framework.
    rsa = RSACryptoServiceProvider(CspParameters(24))
    try:
        rsa.PersistKeyInCsp = False
        rsa.FromXmlString(public)
        return rsa.VerifyData(Encoding.UTF8.GetBytes(body), "SHA256", Convert.FromBase64String(signature))
    finally:
        rsa.Clear()


def _verify_bundle(agent, request, owner):
    body = request["body"]
    if not _verify_signature(agent.reload_key, body, request["signature"]):
        raise ValueError("Signature")
    payload = json.loads(body)
    if (payload["owner"] != owner or payload["instance"] != agent.reload_status["instance"]
            or not 0 < payload["expires"] - time.time() <= 60):
        raise ValueError("Stale")
    root = os.path.join(agent.meta_dir, "bridge")
    manifest = {}
    from System.IO import File, FileAttributes

    def check(item):
        if int(File.GetAttributes(item)) & int(FileAttributes.ReparsePoint):
            raise ValueError("Link")

    def walk(folder, prefix):
        check(folder)
        for name in os.listdir(folder):
            full = os.path.join(folder, name)
            check(full)
            if os.path.isdir(full):
                walk(full, prefix + name + "/")
            else:
                with open(full, "rb") as src:
                    manifest[prefix + name] = hashlib.sha256(src.read()).hexdigest()

    check(agent.meta_dir)
    walk(root, "")
    if manifest != payload["files"] or manifest.get("reload-public.xml") != agent.reload_status["key"]:
        raise ValueError("Bundle")
    return payload["version"]


def _package_modules():
    return dict((k, sys.modules[k]) for k in list(sys.modules)
                if k == "codesys_anywhere_bridge" or k.startswith("codesys_anywhere_bridge."))


def _swap_package(agent, state, poll_ms, version, owner):
    saved = _package_modules()
    root = os.path.join(agent.meta_dir, "bridge")
    sys.path.insert(0, root)
    try:
        for name in saved:
            del sys.modules[name]
        from codesys_anywhere_bridge import daemon_runner as runner
        if os.path.normcase(os.path.dirname(os.path.dirname(os.path.abspath(runner.__file__)))) != os.path.normcase(root):
            raise ValueError("Unexpected package")
        runner._take_over(agent, state, poll_ms, version, owner)
    except BaseException:
        for name in _package_modules():
            del sys.modules[name]
        sys.modules.update(saved)
        raise
    finally:
        sys.path.pop(0)


def _take_over(old, state, poll_ms, version, owner):
    agent = CodesysBridge(old.workspace_root, old.projects, old.system, old.online, old.pou_type_enum)
    agent.use_sp15_manager, agent._login_count = old.use_sp15_manager, old._login_count
    agent.online_issue = old.online_issue
    # SP15/18 cannot recreate native handles on the WinForms stack. Transfer
    # ownership only after the replacement can publish a verified offline beat.
    if old.simulation_session:
        from .simulation_session import SimulationSession
        session = agent.simulation_session = SimulationSession(agent, state)
        prior = old.simulation_session
        session.handle, session.bound_key, session.device = prior.handle, prior.bound_key, prior.device
    if old.online_access:
        from .online_access import OnlineAccess
        access = agent.online_access = OnlineAccess.__new__(OnlineAccess)
        access.__dict__.update(old.online_access.__dict__)
        access.agent, access.tickets = agent, {}
        access.form = access.owner = access.watch = None
    if old.watch_launcher:
        _bind_watch(agent, state, lambda: False)
    agent.reload_key = old.reload_key
    agent.reload_status = dict(instance=uuid.uuid4().hex, key=old.reload_status["key"], phase="starting", owner=owner)
    beat = agent.build_status_payload()
    if (beat["agentVersion"] != version or beat["plcOnline"] is not False
            or beat["protocolVersion"] != old.build_status_payload()["protocolVersion"]
            or _idle_identity(agent, state) != old.reload_identity):
        raise ValueError("Changed")
    gen = state["generation"] + 1
    previous_timer, previous_dialogs = state["timer"], state.get("stop_dialogs")
    stop = timer = None
    try:
        if previous_dialogs:
            from .dialog_worker import start
            stop = start(agent)
        timer = _start_timer(agent, state, gen, poll_ms)
        agent.write_heartbeat()
    except BaseException:
        if timer:
            timer.Dispose()
        if stop:
            stop()
        raise
    state.update(agent=agent, generation=gen, timer=timer, stop_dialogs=stop)
    try:
        previous_timer.Stop()
        previous_timer.Dispose()
        if previous_dialogs:
            previous_dialogs()
    except Exception:
        pass


def _reload_tick(agent, state, poll_ms):
    from .bridge_core import read_json_file
    status = agent.reload_status
    if not status:
        return False
    if status["phase"] == "starting":
        status["phase"] = "active"
        agent.write_heartbeat()
        return True
    # Probe for upgrades at heartbeat cadence, not every queue poll over SMB.
    if (status["phase"] in ("idle", "active") and agent._last_online_beat is not None
            and 0 <= time.time() - agent._last_online_beat < 0.35):
        return False
    lock = os.path.join(agent.meta_dir, "operation.lock")
    try:
        info = read_json_file(lock) if os.path.isfile(lock) else {}
    except Exception:
        info = {}
    if not isinstance(info, dict):
        return False
    owner = info.get("owner")
    if (info.get("operation") != "bridge_upgrade" or info.get("instance") != status["instance"]
            or not re.match(r"^[0-9]+-[a-f0-9-]{36}$", str(owner))
            or not isinstance(info.get("expires"), (int, float))
            or not 0 < info["expires"] - time.time() <= 60):
        if status["phase"] in ("ready", "busy", "failed"):
            status.update(phase="idle", owner=None)
            agent.write_heartbeat()
        return False
    if status.get("owner") != owner:
        agent.reload_identity = _idle_identity(agent, state)
        status.update(owner=owner, phase="ready" if agent.reload_identity else "busy")
        agent.write_heartbeat()
    if status["phase"] == "busy":
        return False
    if status["phase"] == "ready":
        path = os.path.join(agent.transport_dir, "bridge-reload-" + owner + ".json")
        if os.path.isfile(path):
            try:
                request = read_json_file(path)
                if request.get("owner") == owner:
                    if _idle_identity(agent, state) != agent.reload_identity:
                        raise ValueError("Busy")
                    version = _verify_bundle(agent, request, owner)
                    if read_json_file(lock) != info or time.time() >= info["expires"]:
                        raise ValueError("Expired")
                    _swap_package(agent, state, poll_ms, version, owner)
                    return True
            except BaseException as err:
                print("[CODESYS Anywhere] Reload failed: " + type(err).__name__)
                status.update(phase="failed")
    agent.write_heartbeat()
    return True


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
