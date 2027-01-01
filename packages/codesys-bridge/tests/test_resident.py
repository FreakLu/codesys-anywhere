# -*- coding: utf-8 -*-
import os
import sys
import unittest
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from codesys_anywhere_bridge.resident import ResidentJob
from codesys_anywhere_bridge.bridge_core import AgentError
from codesys_anywhere_bridge.read_grant import Identity, Observation


class Reader:
    catalog = [namedtuple("Item", "name kind")("Main.x", "INT")]
    names = ("Main.x",)

    def bind(self, items):
        pass

    def observe(self):
        return Observation(Identity("p", "d", "a", "g", "s"), True, True, 1, True, {"Main.x": "data"})

    def read(self, names):
        return {"Main.x": 1}

    def check_session(self):
        pass

    def close(self):
        pass


class ResidentTest(unittest.TestCase):
    def test_rollover_and_private_history(self):
        now = 0
        job = ResidentJob(Reader(), lambda: now)
        client = dict(session=job.arm)
        owner = dict(client, **job.request("watch_subscribe", dict(client, names=["Main.x"])))
        for now in range(0, 1800500, 250):
            if now != 750:
                job.tick()
            if now % 2000 == 0:
                job.request("watch_poll", owner)
        query = dict(client, seconds=1800)
        with self.assertRaises(AgentError):
            job.request("watch_history", query)
        job.request("watch_share", dict(owner, enabled=True))
        page = job.request("watch_history", query)
        self.assertEqual((page["start"], page["end"]), (2, 7201))
        self.assertEqual(page["rows"][:3], [[500, 1], None, [1000, 1]])
        self.assertEqual(len(page["rows"]), 600)
        job.request("watch_share", dict(owner, enabled=False))
        with self.assertRaises(AgentError):
            job.request("watch_history", query)
        job.request("watch_share", dict(owner, enabled=True))
        now += 4100
        job.tick()
        self.assertIsNone(job.ring)
        self.assertFalse(job.shared)
        job.request("watch_end", client)
        self.assertTrue(job.delivered)
