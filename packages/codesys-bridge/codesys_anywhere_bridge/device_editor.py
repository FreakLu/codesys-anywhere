# -*- coding: utf-8 -*-
"""Interactive device editor. Only IDE gateways and fresh scan results are selectable."""
from __future__ import unicode_literals

import re
import time
import uuid

from .bridge_core import AgentError
from .communication import _get, _label, _endpoint
from .online_access import text
from .read_grant import _require
from .simulation_session import _target
from .xml_compat import normalize_guid, ZERO_GUID


def _snapshot(agent, inspect_only=False):
    _, key, device = _target(agent, allow_device=True, inspect_only=inspect_only)
    _require(device.get_simulation_mode() is False, "DEVICE_REQUIRED")
    settings = device.get_device_communication_settings()
    gateway = normalize_guid(device.get_gateway())
    address = text(device.get_address() or "").strip()
    mode = _get(settings, "TrackingMode")
    # Unconfigured devices can still list gateways. Disagreeing APIs cannot.
    _require(gateway == normalize_guid(settings.gateway_guid) and
             address == text(settings.device_address or "").strip(), "DEVICE_ROUTE_UNVERIFIED")
    return device, (key, gateway, address, int(mode) if mode is not None else None, _label(settings.device_name))


def _gateways(agent):
    rows = {}
    for gate in agent.online.gateways:
        guid = normalize_guid(gate.guid)
        _require(guid != ZERO_GUID and re.match(r"^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$", guid)
                 and guid not in rows and len(rows) < 128, "GATEWAY_AMBIGUOUS")
        driver = _get(gate, "gateway_driver")
        try:
            host, port = _endpoint(gate, driver)
        except Exception:
            host, port = None, None
        rows[guid] = (gate, dict(guid=guid, name=_label(gate.name), driver=_label(_get(driver, "name")),
                                 host=host, port=port))
    return rows


def _row(item, cached=False):
    address = _get(item, "address")
    # The official setter takes the CODESYS address string, never an IP inferred
    # from the name or a converted sequence of driver-specific bytes.
    exact = isinstance(address, (str, text))
    if address is not None and not exact:
        address = ".".join(text(int(n)) for n in address)
    address = _label(address)
    valid = exact and address and re.match(r"^[a-fA-F0-9]+(?:[.][a-fA-F0-9]+)*$", address)
    return dict(address=address, name=_label(_get(item, "device_name")),
                vendor=_label(_get(item, "vendor_name")), model=_label(_get(item, "type_name")),
                selectable=bool(valid and (cached or _get(item, "locked_in_cache") is not True)))


def _check_scan(agent, gate, row, proof, continuing=False):
    # Some gateway adapters return a complete live scan but never populate the gateway cache.
    # Only the current operator scan may stand in for a consistently empty cache.
    cached = gate.get_cached_network_scan_result()
    if cached is None or len(cached) > 256:
        raise AgentError("SCAN_CHANGED", "Cannot verify the gateway cache.")
    if len(cached):
        if proof is not None:
            proof["uncached"] = False
        matches = [_row(item, cached=True) for item in cached]
        matches = [m for m in matches if (m["address"] or "").upper() == row["address"].upper()]
        # locked_in_cache is mutable cache metadata. Only a fresh, unlocked
        # scan row can be selected. The cached row must still identify it.
        _require(matches == [row], "SCAN_CHANGED")
        return
    _require(proof is not None and proof is getattr(agent, "device_scan", None)
             and proof["uncached"] and row in proof["verified"], "SCAN_CHANGED")
    # A login already dispatched may cross the deadline while the IDE prompts.
    # An owned logout separately verifies the native session and lease.
    _require(continuing or 0 <= time.time() - proof["issued"] <= 120, "SELECTION_EXPIRED")


def _issue(agent, state):
    ticket = str(uuid.uuid4())
    agent.device_selection = (ticket, time.time(), state)
    return ticket


def _checked(agent, params):
    _require(agent.use_sp15_manager and agent.online is not None, "ONLINE_BRIDGE_UPDATE_REQUIRED")
    _require(isinstance(params, dict), "INVALID_REQUEST")
    mode = params.get("mode")
    # Editor clicks use a separate ticket namespace. MCP/CLI online-login
    # continues to check the persistent, target-specific operator grant.
    if mode in ("status", "login", "logout", "authenticate", "prompt", "finish", "cancel"):
        _require(agent.online_access is not None, "ONLINE_API_UNAVAILABLE")
        return agent.online_access.request(params, editor=True)
    expected = {"list": {"mode"}, "scan": {"mode", "ticket", "gateway"},
                "apply": {"mode", "ticket", "index"}}.get(mode)
    _require(expected is not None and set(params) == expected, "INVALID_REQUEST")
    device, target = _snapshot(agent, inspect_only=mode == "list")
    gateways = _gateways(agent)
    if mode == "list":
        descriptions = dict((guid, pair[1]) for guid, pair in gateways.items())
        return dict(device=target[0][3], label=_label(device.get_name()), current=target[1],
                    gateways=list(descriptions.values()), ticket=_issue(agent, (target, descriptions, None)))
    saved = getattr(agent, "device_selection", None)
    agent.device_selection = None
    _require(saved and saved[0] == params["ticket"] and 0 <= time.time() - saved[1] <= 120,
             "SELECTION_EXPIRED")
    previous, choices, scan = saved[2]
    _require(previous == target, "ONLINE_TARGET_CHANGED")
    agent._require_offline()
    if mode == "scan":
        guid = params["gateway"]
        _require(scan is None and guid in choices and guid in gateways and choices[guid] == gateways[guid][1],
                 "GATEWAY_CHANGED")
        gate, description = gateways[guid]
        agent.device_scan = None
        started = time.time()
        targets = gate.perform_network_scan()
        finished = time.time()
        _require(len(targets) <= 256, "SCAN_TOO_LARGE")
        rows = [_row(item) for item in targets]
        counts = {}
        for row in rows:
            address = (row["address"] or "").upper()
            counts[address] = counts.get(address, 0) + 1
        for row in rows:
            if counts[(row["address"] or "").upper()] != 1:
                row["selectable"] = False
        proof = None
        access = agent.online_access
        if rows and access and access.device and access.can_select:
            # Do not use this exception to change a route. Bind the scan to
            # the existing named path and require a complete, unique identity.
            verified = [dict(r) for r in rows if r["selectable"] and r["model"] and r["vendor"]
                        and r["name"] and r["name"] == target[4] and target[3] in (1, 5)
                        and target[1:3] == (guid, r["address"])]
            if verified:
                # Reacquire the gateway as apply/login do. A scan wrapper may
                # retain local results that a new ScriptGateway cannot see.
                current = _gateways(agent).get(guid)
                _require(current and current[1] == description, "GATEWAY_CHANGED")
                cache = current[0].get_cached_network_scan_result()
                if cache is not None:
                    proof = dict(issued=finished, verified=verified, uncached=not len(cache))
        _require(target == _snapshot(agent)[1], "ONLINE_TARGET_CHANGED")
        agent.device_scan = proof
        return dict(devices=rows, scanMs=max(0, int((finished - started) * 1000)),
                    ticket=_issue(agent, (target, description, (rows, proof))))

    index = params["index"]
    _require(scan is not None, "INVALID_REQUEST")
    scan, proof = scan
    _require(type(index) is int and 0 <= index < len(scan), "INVALID_REQUEST")
    row = scan[index]
    _require(row["selectable"], "DEVICE_AMBIGUOUS")
    guid = choices["guid"]
    _require(guid in gateways and gateways[guid][1] == choices, "GATEWAY_CHANGED")
    gate = gateways[guid][0]
    try:
        _check_scan(agent, gate, row, proof)
    except AgentError:
        raise
    except Exception:
        raise AgentError("SCAN_CHECK_FAILED", "Could not read the gateway cache.")
    access = agent.online_access
    _require(not access or (not access.form and not access.owner and not access.watch and not access.prompt), "DEVICE_BUSY")
    agent._require_offline()
    _require(target == _snapshot(agent)[1], "ONLINE_TARGET_CHANGED")
    # Change only the in-memory communication path. Never save other IDE changes.
    same_path = target[1:3] == (guid, row["address"])
    # SP18 may keep a saved, named address in Dummy mode. Reassigning the
    # same address clears its name and dirties the copy without activating it.
    # Bind only the operator's fresh, complete identity for this login.
    selected = bool(same_path and target[3] == 5 and access and access.can_select and access.device
                    and proof is not None and proof is getattr(agent, "device_scan", None)
                    and row in proof["verified"] and 0 <= time.time() - proof["issued"] <= 120)
    if same_path and target[3] == 5 and not selected:
        raise AgentError("DEVICE_PATH_INACTIVE", "Cannot verify a named controller at this address.")
    if not selected and not (same_path and target[3] == 1):
        try:
            device.set_gateway_and_address(gate, row["address"])
        except Exception:
            raise AgentError("DEVICE_PATH_SET_FAILED", "CODESYS rejected the selected path.")
    try:
        current, check = _snapshot(agent, inspect_only=True)
    except AgentError:
        raise
    except Exception:
        raise AgentError("ROUTE_READBACK_FAILED", "Cannot read the configured path.")
    _require(current == device and target[0] == check[0] and check[1:3] == (guid, row["address"])
             and (not selected or check == target), "ROUTE_READBACK_FAILED")
    _require(check[3] == 1 or selected, "DEVICE_PATH_INACTIVE")
    if access and access.device and access.can_select:
        access.stage_selection(current, check, choices, row, proof)
    return dict(gateway=guid, address=row["address"], reload=True, scanBound=selected)


def device_editor(agent, params):
    try:
        return _checked(agent, params)
    except AgentError:
        raise
    except Exception:
        # Vendor diagnostics may include credentials or driver parameters.
        raise AgentError("DEVICE_EDITOR_FAILED", "Check the selected gateway and the device editor.")
