# -*- coding: utf-8 -*-
"""Internal read policy. No queue action can issue a grant.

The IDE adapter must supply independent identity evidence, a fresh login
generation and resolved symbol kinds. Never deserialize these from a request.
"""
from collections import namedtuple
import re

from .bridge_core import AgentError
from .xml_compat import ZERO_GUID

try:
    _text = basestring
except NameError:
    _text = str

# The generation must change on relogin even when the SP15 session ID repeats.
Identity = namedtuple("Identity", "project device application generation program")
Observation = namedtuple("Observation", "identity simulation logged_in login_count program_verified symbols")
class DeviceObservation(Observation):
    """Constructed only after checking the local operator grant and the live route."""
    __slots__ = ()


_PATH = re.compile(r"^[a-zA-Z_][a-zA-Z_0-9]*(?:\.[A-Za-z_][a-zA-Z_0-9]*(?:\[-?[0-9]{1,10}\])?){1,8}\Z")


def _require(condition, code):
    if not condition:
        raise AgentError(code, "Read refused: " + code)


def _known(value):
    return (isinstance(value, _text) and value.strip() and
            value.strip().strip("{}").lower() not in ("", "0", "unknown", ZERO_GUID))


def _validate(observed, names):
    _require((type(observed) is Observation and observed.simulation is True) or
             (type(observed) is DeviceObservation and observed.simulation is False), "SIMULATION_REQUIRED")
    _require(observed.logged_in is True and type(observed.login_count) is int and
             observed.login_count == 1, "LOGIN_NOT_UNIQUE")
    _require(isinstance(observed.identity, Identity) and all(_known(v) for v in observed.identity)
             and observed.program_verified is True, "IDENTITY_UNVERIFIED")
    # A syntactically simple name can still be a property with a getter.
    _require(isinstance(observed.symbols, dict) and
             all(observed.symbols.get(n) == ("indexed-data" if "[" in n else "data") for n in names), "SYMBOL_NOT_DATA")


def _finite_ms(value):
    return type(value) in (float, int) and 0 <= value < float("inf")


class ReadGrant(object):
    """A short-lived local approval for one exact signal set and purpose."""

    def __init__(self, observed, names, purpose, now_ms, ttl_ms):
        _require(purpose in ("snapshot", "capture"), "INVALID_PURPOSE")
        _require(isinstance(names, (tuple, list)) and 1 <= len(names) <= 8 and
                 all(isinstance(n, _text) and len(n) <= 256 and _PATH.match(n) for n in names)
                 and len(set(n.lower() for n in names)) == len(names), "INVALID_SIGNALS")
        _require(_finite_ms(now_ms) and _finite_ms(ttl_ms) and 0 < ttl_ms <= 60000, "INVALID_TIME")
        _validate(observed, names)
        self._observation_type = type(observed)
        self._identity = observed.identity
        self._names = tuple(names)
        self._purpose = purpose
        self._previous = now_ms
        self._deadline = now_ms + ttl_ms
        self._revoked = False

    def revoke(self):
        self._revoked = True

    def check(self, observed, names, purpose, now_ms):
        _require(not self._revoked, "GRANT_REVOKED")
        # Fail closed on any error. A later matching session cannot revive this grant.
        self._revoked = True
        _require(_finite_ms(now_ms) and self._previous <= now_ms < self._deadline, "GRANT_EXPIRED")
        _require(purpose == self._purpose and isinstance(names, (list, tuple))
                 and tuple(names) == self._names, "GRANT_SCOPE_MISMATCH")
        _validate(observed, self._names)
        _require(type(observed) is self._observation_type and observed.identity == self._identity, "IDENTITY_CHANGED")
        self._previous = now_ms
        self._revoked = False
