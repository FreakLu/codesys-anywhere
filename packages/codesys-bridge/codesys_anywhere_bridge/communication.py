# -*- coding: utf-8 -*-
"""Read IDE configuration and existing scan records only. No network operations."""
from __future__ import unicode_literals

import re

from .bridge_core import AgentError
from .online_access import _route, text
from .read_grant import _require
from .simulation_session import _target
from .xml_compat import normalize_guid


def _get(obj, name):
    # Optional properties differ between service packs and vendor drivers.
    try:
        return getattr(obj, name, None)
    except Exception:
        return None


def _label(value):
    value = text(value or "").strip()
    if value and len(value) <= 256 and not re.search(r"[\x00-\x1f\x7f-\x9f]", value):
        return value
    return None


def _endpoint(gateway, driver):
    # Parameter ids are driver-specific. Never serialize the parameter bag or
    # guess ports by index. Unknown/localized descriptors can be unavailable.
    params = _get(gateway, "config_params")
    host = port = None
    if params is not None:
        for desc in _get(driver, "gateway_parameters") or ():
            key = re.sub(r"[\s_-]", "", text(_get(desc, "name") or "")).lower()
            if key in ("ipaddress", "hostname", "host", "address", "ip地址", "主机名"):
                val = _label(params.get(desc.id))
                if val and re.match(r"^[a-zA-Z0-9.:_-]+$", val):
                    host = val
            elif key in ("port", "tcpport", "端口", "tcp端口"):
                val = _label(params.get(desc.id))
                if val and re.match(r"^[0-9]{1,5}$", val) and 0 < int(val) <= 65535:
                    port = int(val)
    return host, port


def _cached(gateway):
    try:
        targets = gateway.get_cached_network_scan_result()
        rows = []
        for item in targets:
            if len(rows) == 64:
                return dict(devices=rows, truncated=True)
            addr = _get(item, "address")
            rows.append(dict(name=_label(_get(item, "device_name")),
                             vendor=_label(_get(item, "vendor_name")),
                             model=_label(_get(item, "type_name")),
                             address=_label(addr) if isinstance(addr, (str, text)) else
                             _label(".".join(text(int(n)) for n in addr)) if addr is not None else None))
        return dict(devices=rows, truncated=False)
    except Exception:
        return None


def _gateway(online, guid):
    gateways = _get(online, "gateways")
    if gateways is None:
        return dict(status="unavailable")
    matches = [g for g in gateways if normalize_guid(_get(g, "guid")) == guid]
    if len(matches) != 1:
        return dict(status="ambiguous" if matches else "missing")
    gateway = matches[0]
    driver = _get(gateway, "gateway_driver")
    try:
        host, port = _endpoint(gateway, driver)
    except Exception:
        host = port = None
    return dict(status="configured", name=_label(_get(gateway, "name")),
                driver=_label(_get(driver, "name")), host=host, port=port, cache=_cached(gateway))


def _read(agent):
    app, key, device = _target(agent, allow_device=True, inspect_only=True)
    route = _route(device, inspect_only=True)
    result = dict(target=route[0], device=_label(device.get_name()), application=_label(app.get_name()),
                  ideVersion=_label(agent._ide_version()), verifiedOnline=False)
    if route[0] == "device":
        settings = _get(device, "get_device_communication_settings")
        settings = settings() if hasattr(settings, "__call__") else None
        endpoint = _label(_get(settings, "scanned_ip_address_and_port"))
        if endpoint and not re.match(r"^[0-9a-fA-F.:\[\]]+:[0-9]{1,5}$", endpoint):
            endpoint = None
        result.update(gatewayGuid=route[1], address=route[2] or None,
                      tracking=route[3] if len(route) > 3 else None,
                      configuredName=_label(_get(settings, "device_name")),
                      gateway=_gateway(agent.online, route[1]),
                      lastScan=dict(name=_label(_get(settings, "scanned_device_name")),
                                    endpoint=endpoint, model=_label(_get(settings, "scanned_target_name")),
                                    vendor=_label(_get(settings, "scanned_target_vendor")),
                                    version=_label(_get(settings, "scanned_target_version")),
                                    targetId=_label(_get(settings, "scanned_target_id"))))
    _, current, selected = _target(agent, allow_device=True, inspect_only=True, bound_device=device)
    _require(key == current and route == _route(selected, inspect_only=True), "ONLINE_TARGET_CHANGED")
    return result


def communication_info(agent, params):
    _require(not params, "INVALID_REQUEST")
    try:
        return _read(agent)
    except AgentError:
        raise
    except Exception:
        # Vendor exceptions may contain sensitive connection parameters.
        raise AgentError("COMMUNICATION_UNAVAILABLE", "Cannot read IDE communication settings.")
