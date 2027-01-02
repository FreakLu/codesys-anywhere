import os
import sys
import tempfile
import unittest
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from codesys_anywhere_bridge import online_access as access
from codesys_anywhere_bridge.bridge_core import AgentError, CodesysBridge, atomic_write_json
from codesys_anywhere_bridge.read_grant import DeviceObservation, Identity, Observation, ReadGrant
from codesys_anywhere_bridge.simulation_session import _target


class Applications(list):
    @property
    def Length(self):
        return len(self)


class AccessTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = tmp.name
        path = os.path.join(self.root, "fixture.project")
        with open(path, "wb") as f:
            f.write(b"mock")
        self.app = NS(guid="app", get_name=lambda: "Application", is_uptodate=True)
        self.device = NS(guid="dev", get_name=lambda: "Device", get_children=lambda deep: [self.app],
                         get_simulation_mode=lambda: False, get_address=lambda: "00AF",
                         get_gateway=lambda: "11111111-1111-1111-1111-111111111111")
        self.project = NS(path=path, active_application=self.app, dirty=False,
                          get_children=lambda deep: [self.device])
        self.apps = Applications()
        self.handle = Mock(application_state="run", is_logged_in=False)
        self.handle.login.side_effect = lambda *args: self.attach()
        self.handle.logout.side_effect = self.detach
        self.agent = CodesysBridge(self.root, NS(primary=self.project), NS(version="3.5.15.0"),
                                    NS(create_online_application=Mock(return_value=self.handle)))
        atomic_write_json(os.path.join(self.agent.meta_dir, "config.json"), dict(projectFile="fixture.project"))
        def prop(key):
            return NS(CanRead=True, GetIndexParameters=lambda: Applications(),
                      GetValue=lambda obj, index: getattr(obj, key))
        contract = NS(GetProperty=prop, Assembly=NS(GetType=lambda name: NS(GetProperty=prop)))
        for fixture in [patch.object(access, "_bind_sp15_applications", return_value=(lambda: self.apps, contract)),
                        patch.object(access, "_local_directory", return_value=os.path.join(self.root, "profile")),
                        patch.dict(sys.modules, System=NS(Object=NS(ReferenceEquals=lambda a,b: a is b)),
                                   scriptengine=NS(OnlineChangeOption=NS(Keep=3)))]:
            fixture.start()
            self.addCleanup(fixture.stop)
        self.service = access.OnlineAccess(self.agent, {})
        self.agent.online_access = self.service

    def info(self, **params):
        return self.agent.dispatch_request(dict(action="communication_info", params=params))

    def test_read_ide_route_and_cache_without_session_or_network(self):
        self.agent.online_access = None
        self.agent.online.create_online_application.reset_mock()  # exclude fixture setup
        self.device.get_device_communication_settings = lambda: NS(
            device_name="PLC-A", TrackingMode=0, scanned_ip_address_and_port="192.0.2.1:11740")
        gateway = NS(guid=self.device.get_gateway(), name="Same name",
                     gateway_driver=NS(name="TCP/IP", gateway_parameters=[
                         NS(id=7, name="IP-Address"), NS(id=9, name="Port"), NS(id=10, name="Password")]),
                     config_params={7:"localhost", 9:1217, 10:"private-secret"},
                     perform_network_scan=Mock(), get_cached_network_scan_result=lambda: [
                         NS(address=[1, 2], device_name="PLC-A"), NS(address=[1, 3], device_name="PLC-A")])
        self.agent.online.gateways = [NS(name=gateway.name, guid="other"), gateway]
        report = self.info()["data"]
        self.assertFalse(report["verifiedOnline"])
        self.assertEqual(report["gateway"]["port"], 1217)
        self.assertEqual(report["gateway"]["host"], "localhost")
        self.assertEqual(report["lastScan"]["endpoint"], "192.0.2.1:11740")
        self.assertEqual([r["address"] for r in report["gateway"]["cache"]["devices"]], ["1.2", "1.3"])
        self.assertNotIn("private-secret", str(report))
        gateway.perform_network_scan.assert_not_called()
        self.agent.online.create_online_application.assert_not_called()
        self.agent.online.gateways.append(gateway)
        self.assertEqual(self.info()["data"]["gateway"], dict(status="ambiguous"))
        self.assertEqual(self.info(address="new")["code"], "INVALID_REQUEST")

    def test_name_only_is_inspectable_but_not_an_approved_route(self):
        self.device.get_device_communication_settings = lambda: NS(
            gateway_guid=self.device.get_gateway(), TrackingMode=0, device_name="Drive")
        self.device.get_address = lambda: ""
        data = self.info()["data"]
        self.assertEqual((data["tracking"], data["configuredName"], data["address"]), ("Name", "Drive", None))
        with self.assertRaisesRegex(AgentError, "DEVICE_ROUTE_UNVERIFIED"):
            self.service.check_read()

    def test_sp18_placeholder_reports_saved_route_but_cannot_bind_or_monitor(self):
        settings = NS(gateway_guid=self.device.get_gateway(), device_address="00F7",
                      TrackingMode=5, device_name="test-plc", scanned_ip_address_and_port="")
        self.device.get_address = lambda: "00F7"
        self.device.get_device_communication_settings = lambda: settings
        self.agent.online.create_online_application.reset_mock()
        data = self.info()["data"]
        self.assertEqual((data["tracking"], data["address"], data["configuredName"]),
                         ("Dummy", "00F7", "test-plc"))
        self.assertFalse(data["verifiedOnline"])
        self.assertIsNone(data["lastScan"]["endpoint"])
        with self.assertRaisesRegex(AgentError, "DEVICE_ROUTE_UNVERIFIED"):
            access.OnlineAccess(self.agent, {})
        with self.assertRaisesRegex(AgentError, "DEVICE_ROUTE_UNVERIFIED"):
            self.service.check_read()
        self.agent.online.create_online_application.assert_not_called()
        self.handle.login.assert_not_called()
        settings.device_address = "00AA"
        self.assertEqual(self.info()["code"], "DEVICE_ROUTE_UNVERIFIED")
        settings.device_address = "00F7"
        for mode in (4, 99):
            settings.TrackingMode = mode
            self.assertEqual(self.info()["code"], "DEVICE_ROUTE_UNVERIFIED")

    def test_route_changes_and_optional_api_absence(self):
        self.assertEqual(self.info()["data"]["gateway"]["status"], "unavailable")
        self.device.get_address = Mock(side_effect=["00AF", "00BF"])
        self.assertEqual(self.info()["code"], "ONLINE_TARGET_CHANGED")
        self.device.get_simulation_mode = lambda: True
        self.assertNotIn("gateway", self.info()["data"])
        self.project.dirty = True
        self.assertTrue(self.info()["ok"])

    def attach(self):
        self.apps.append(NS(IsLoggedIn=True, ApplicationGuid="app", ApplicationSessionId=7))
        self.handle.is_logged_in = True

    def detach(self):
        self.apps.clear()
        self.handle.is_logged_in = False

    def approve(self):
        atomic_write_json(self.service.file, self.service.binding)

    def request(self, mode, **args):
        ticket = self.service.request(dict(mode="status"))["ticket"]
        return self.service.request(dict(mode=mode, ticket=ticket, **args))

    def editor(self, **params):
        return self.agent.dispatch_request(dict(action="device_editor", params=params))

    def setup_gateway(self):
        self.agent.use_sp15_manager = True
        self.agent._login_count = lambda: 0
        guid = self.device.get_gateway()
        self.settings = NS(gateway_guid=guid, device_address="00AF", device_name="PLC", TrackingMode=5)
        self.device.get_device_communication_settings = lambda: self.settings
        self.device.get_address = lambda: self.settings.device_address
        def assign(gateway, address):
            self.settings.device_address = address
            self.settings.TrackingMode = 1
        self.device.set_gateway_and_address = Mock(side_effect=assign)
        self.target = NS(address="00F7", device_name="Test", type_name="Linux", vendor_name="Vendor")
        self.gateway = NS(guid=guid, name="Local", perform_network_scan=Mock(return_value=[self.target]),
                          get_cached_network_scan_result=Mock(return_value=[self.target]))
        self.agent.online.gateways = [self.gateway]

    def scan(self):
        ticket = self.editor(mode="list")["data"]["ticket"]
        return self.editor(mode="scan", ticket=ticket, gateway=self.gateway.guid)["data"]

    def test_explicit_path_preview_then_single_apply_without_login_or_save(self):
        self.assertEqual(self.editor(mode="list")["code"], "ONLINE_BRIDGE_UPDATE_REQUIRED")
        self.setup_gateway()
        self.assertTrue(self.editor(mode="list")["ok"])
        self.gateway.perform_network_scan.assert_not_called()
        batch = self.scan()
        self.assertTrue(batch["devices"][0]["selectable"])
        self.device.set_gateway_and_address.assert_not_called()
        self.assertEqual(self.editor(mode="apply", ticket=batch["ticket"], index=0, address="00AA")["code"],
                         "INVALID_REQUEST")
        result = self.editor(mode="apply", ticket=batch["ticket"], index=0)
        self.assertEqual(result["data"]["address"], "00F7")
        self.assertEqual(self.editor(mode="apply", ticket=batch["ticket"], index=0)["code"], "SELECTION_EXPIRED")
        self.device.set_gateway_and_address.assert_called_once_with(self.gateway, "00F7")
        self.handle.login.assert_not_called()

    def test_sp18_dummy_requires_unique_named_scan_without_rewriting_the_same_address(self):
        self.setup_gateway()
        self.agent.system.version = "3.5.18.60"
        self.settings.device_address, self.settings.device_name = "00F7", "Test"
        service = self.agent.online_access = access.OnlineAccess(self.agent, {}, prepare_device=True)
        self.assertEqual(service.heartbeat()["issue"], "DEVICE_ROUTE_UNVERIFIED")
        batch = self.scan()
        self.assertTrue(self.editor(mode="apply", ticket=batch["ticket"], index=0)["ok"])
        self.device.set_gateway_and_address.assert_not_called()
        self.assertFalse(service.heartbeat()["approved"])
        self.assertEqual(service.heartbeat()["state"], "offline")
        self.attach()
        self.assertFalse(service.heartbeat()["owned"])
        self.assertEqual(service.heartbeat()["state"], "run")
        self.settings.device_address = "00AB"
        self.assertEqual(service.heartbeat()["issue"], "ONLINE_TARGET_CHANGED")
        self.handle.login.assert_not_called()

    def sp18_empty_cache(self):
        self.setup_gateway()
        self.agent.system.version = "3.5.18.60"
        self.settings.device_address, self.settings.device_name = "00F7", "Test"
        self.gateway.get_cached_network_scan_result.return_value = []
        self.service = self.agent.online_access = access.OnlineAccess(self.agent, {}, prepare_device=True)

    def test_sp18_uncached_scan_covers_apply_and_login_but_not_late_relogin(self):
        self.sp18_empty_cache()
        batch = self.scan()
        self.assertGreaterEqual(batch["scanMs"], 0)
        self.assertTrue(self.editor(mode="apply", ticket=batch["ticket"], index=0)["ok"])
        self.assertFalse(self.service.heartbeat()["approved"])
        self.approve()
        result = self.request("login")
        self.assertTrue(result["readable"])
        self.agent.device_scan["issued"] -= 121
        self.assertFalse(self.request("logout", lease=result["lease"])["owned"])
        with self.assertRaisesRegex(AgentError, "SELECTION_EXPIRED"):
            self.request("login")
        self.gateway.perform_network_scan.assert_called_once_with()
        self.handle.login.assert_called_once_with(3, False)
        self.device.set_gateway_and_address.assert_not_called()

    def test_sp18_scan_and_followup_can_use_distinct_gateway_wrappers(self):
        self.sp18_empty_cache()
        fresh = NS(guid=self.gateway.guid, name=self.gateway.name,
                   get_cached_network_scan_result=Mock(return_value=[]))
        self.gateway.get_cached_network_scan_result.return_value = [self.target]
        self.gateway.perform_network_scan.side_effect = lambda: setattr(self.agent.online, "gateways", [fresh]) or [self.target]
        batch = self.scan()
        self.assertTrue(self.editor(mode="apply", ticket=batch["ticket"], index=0)["ok"])
        self.device.set_gateway_and_address.assert_not_called()
        self.gateway.perform_network_scan.assert_called_once_with()

    def test_uncached_scan_never_retargets_or_accepts_incomplete_identity(self):
        self.sp18_empty_cache()
        for field, value in (("address", "00FF"), ("device_name", "Other"), ("vendor_name", "")):
            with patch.object(self.target, field, value):
                batch = self.scan()
                self.assertEqual(self.editor(mode="apply", ticket=batch["ticket"], index=0)["code"], "SCAN_CHANGED")
        self.service.can_select = False
        batch = self.scan()
        self.assertEqual(self.editor(mode="apply", ticket=batch["ticket"], index=0)["code"], "SCAN_CHANGED")
        self.device.set_gateway_and_address.assert_not_called()

    def test_scan_proof_cannot_override_conflict_new_scan_or_disappearing_cache(self):
        self.sp18_empty_cache()
        batch = self.scan()
        self.assertTrue(self.editor(mode="apply", ticket=batch["ticket"], index=0)["ok"])
        self.service.heartbeat()
        self.approve()
        self.gateway.get_cached_network_scan_result.return_value = [self.target, self.target]
        with self.assertRaisesRegex(AgentError, "SCAN_CHANGED"):
            self.request("login")
        self.gateway.get_cached_network_scan_result.return_value = []
        with self.assertRaisesRegex(AgentError, "SCAN_CHANGED"):
            self.request("login")
        batch = self.scan()
        self.assertTrue(self.editor(mode="apply", ticket=batch["ticket"], index=0)["ok"])
        self.service.heartbeat()
        self.scan()
        with self.assertRaisesRegex(AgentError, "SCAN_CHANGED"):
            self.request("login")
        self.gateway.get_cached_network_scan_result.return_value = [self.target]
        batch = self.scan()
        self.gateway.get_cached_network_scan_result.return_value = []
        self.assertEqual(self.editor(mode="apply", ticket=batch["ticket"], index=0)["code"], "SCAN_CHANGED")
        self.handle.login.assert_not_called()

    def test_cache_lock_is_not_device_identity_but_pinned_scan_entries_are_ineligible(self):
        self.setup_gateway()
        batch = self.scan()
        self.target.locked_in_cache = True
        self.assertTrue(self.editor(mode="apply", ticket=batch["ticket"], index=0)["ok"])
        self.assertFalse(self.scan()["devices"][0]["selectable"])
        self.target.locked_in_cache = False
        self.gateway.perform_network_scan.return_value = [self.target, NS(address="00f7")]
        self.assertFalse(any(r["selectable"] for r in self.scan()["devices"]))

    def test_changed_cache_ambiguous_result_dirty_or_online_blocks_path(self):
        self.setup_gateway()
        batch = self.scan()
        self.target.device_name = "Different"
        self.assertEqual(self.editor(mode="apply", ticket=batch["ticket"], index=0)["code"], "SCAN_CHANGED")
        self.gateway.perform_network_scan.return_value = [self.target, self.target]
        batch = self.scan()
        self.assertFalse(batch["devices"][0]["selectable"])
        self.assertEqual(self.editor(mode="apply", ticket=batch["ticket"], index=0)["code"], "DEVICE_AMBIGUOUS")
        batch = self.scan()
        self.agent._login_count = lambda: 1
        self.assertEqual(self.editor(mode="apply", ticket=batch["ticket"], index=0)["code"], "PLC_ONLINE")
        self.project.dirty = True
        ticket = self.editor(mode="list")["data"]["ticket"]
        self.assertEqual(self.editor(mode="scan", ticket=ticket, gateway=self.gateway.guid)["code"], "SAVE_PROJECT_FIRST")
        self.device.set_gateway_and_address.assert_not_called()

    def editor_session(self, mode, **params):
        ticket = self.editor(mode="status")["data"]["ticket"]
        return self.editor(mode=mode, ticket=ticket, **params)

    def test_editor_login_and_read_use_current_session_without_granting_agent_login(self):
        for version in ("3.5.15.0", "3.5.16.10", "3.5.18.60", "3.5.21.0"):
            with self.subTest(version=version):
                self.setup_gateway()
                self.agent.system.version = version
                self.settings.device_address, self.settings.device_name = "00F7", "Test"
                self.gateway.get_cached_network_scan_result.return_value = []
                self.service = self.agent.online_access = access.OnlineAccess(self.agent, {}, prepare_device=True)
                scan = self.scan()
                self.assertTrue(self.editor(mode="apply", ticket=scan["ticket"], index=0)["ok"])
                self.assertFalse(self.service.heartbeat()["approved"])
                wrong = self.service.request({"mode": "status"})["ticket"]
                self.assertEqual(self.editor(mode="login", ticket=wrong)["code"], "ONLINE_REQUEST_EXPIRED")
                result = self.editor_session("login")["data"]
                self.assertTrue(result["editorOwned"] and result["sessionRead"] and result["readable"])
                self.assertFalse(result["approved"] or os.path.exists(self.service.file))
                self.service.check_read()
                with self.assertRaisesRegex(AgentError, "SESSION_NOT_OWNED"):
                    self.request("logout", lease=result["lease"])
                self.assertFalse(self.editor_session("logout", lease=result["lease"])["data"]["readable"])
                with self.assertRaisesRegex(AgentError, "LOCAL_APPROVAL_REQUIRED"):
                    self.request("login")
                self.handle.login.assert_called_with(3, False)
                self.handle.start.assert_not_called()
                self.device.set_gateway_and_address.assert_not_called()

    def test_manual_session_needs_no_extra_prompt_and_never_becomes_editor_owned(self):
        self.agent.use_sp15_manager = True
        self.attach()
        self.assertTrue(self.service.summary()["readable"])
        self.assertFalse(self.service.approved())
        self.service.check_read()
        self.assertFalse(self.editor_session("login")["data"]["editorOwned"])
        self.assertEqual(self.editor_session("logout", lease="wrong")["code"], "SESSION_NOT_OWNED")
        self.handle.login.assert_not_called()
        self.handle.logout.assert_not_called()
        self.detach()
        self.assertFalse(self.service.summary()["readable"])

    def test_editor_cannot_set_approval_or_supply_login_options(self):
        self.setup_gateway()
        self.assertEqual(self.editor_session("login", download=True)["code"], "INVALID_REQUEST")
        self.assertEqual(self.editor_session("login", address="00FF")["code"], "INVALID_REQUEST")
        self.project.dirty = True
        self.assertEqual(self.editor_session("login")["code"], "SAVE_PROJECT_FIRST")
        self.handle.login.assert_not_called()

    def test_device_authentication_is_explicit_and_does_not_log_in_application(self):
        from unittest.mock import MagicMock
        self.agent.use_sp15_manager = True
        self.agent._login_count = lambda: 0
        connection = MagicMock(connected=True)
        self.agent.online.create_online_device = MagicMock()
        self.agent.online.create_online_device.return_value.__enter__.return_value = connection
        with self.assertRaisesRegex(AgentError, "LOCAL_APPROVAL_REQUIRED"):
            self.request("authenticate")
        self.approve()
        self.assertEqual(self.request("authenticate")["state"], "offline")
        connection.connect.assert_called_once_with()
        self.handle.login.assert_not_called()

    def test_agent_cannot_grant_permission_or_supply_target(self):
        with self.assertRaisesRegex(AgentError, "LOCAL_APPROVAL_REQUIRED"):
            self.request("login")
        for mode in ["allow", "download", "start", "write_variable"]:
            with self.assertRaises(AgentError) as error:
                self.request(mode)
            self.assertEqual(error.exception.code, "INVALID_REQUEST")
        self.approve()
        with self.assertRaisesRegex(AgentError, "INVALID_REQUEST"):
            self.request("login", address="00FF")
        self.handle.login.assert_not_called()
        with self.assertRaisesRegex(AgentError, "SIMULATION_REQUIRED"):
            _target(self.agent)

    def test_unmatched_dummy_echo_is_not_activation_and_tracked_path_is_idempotent(self):
        self.sp18_empty_cache()
        self.gateway.get_cached_network_scan_result.return_value = [self.target]
        self.settings.device_name = "Other"
        self.assertEqual(self.editor(mode="apply", ticket=self.scan()["ticket"], index=0)["code"],
                         "DEVICE_PATH_INACTIVE")
        self.assertEqual(self.service.heartbeat()["issue"], "DEVICE_ROUTE_UNVERIFIED")
        self.settings.device_name, self.settings.TrackingMode = "Test", 1
        self.assertFalse(self.editor(mode="apply", ticket=self.scan()["ticket"], index=0)["data"]["scanBound"])
        self.device.set_gateway_and_address.assert_not_called()
        self.handle.login.assert_not_called()

    def test_upgrade_from_pre_prompt_bridge_migrates_handle_and_discards_tickets(self):
        self.sp18_empty_cache()
        old = self.service
        ticket = self.editor(mode="status")["data"]["ticket"]
        del old.prompt, old.credential_error
        upgraded = self.agent.online_access = access.OnlineAccess.from_idle(old, self.agent, {})
        self.assertIs(upgraded.handle, old.handle)
        self.assertEqual(upgraded.heartbeat()["issue"], "DEVICE_ROUTE_UNVERIFIED")
        self.assertEqual(self.editor(mode="login", ticket=ticket)["code"], "ONLINE_REQUEST_EXPIRED")
        result = self.editor(mode="apply", ticket=self.scan()["ticket"], index=0)["data"]
        self.assertTrue(result["scanBound"])
        self.assertEqual(upgraded.heartbeat()["state"], "offline")
        self.assertEqual(self.settings.TrackingMode, 5)
        self.device.set_gateway_and_address.assert_not_called()
        self.credential_fixture()
        self.assertTrue(self.editor_session("prompt", operation="login", channel="editor")["ok"])
        self.assertTrue(self.editor(mode="cancel", prompt="opaque")["ok"])
        upgraded.credential_error = True
        other = access.OnlineAccess.from_idle(upgraded, self.agent, {})
        self.assertTrue(other.credential_error)
        self.assertIsNone(other.selection)
        self.assertEqual(other.heartbeat()["issue"], "DEVICE_ROUTE_UNVERIFIED")
        self.handle.login.assert_not_called()

    def test_cached_placeholder_selection_expires_and_cannot_override_target(self):
        self.sp18_empty_cache()
        self.gateway.get_cached_network_scan_result.return_value = [self.target]
        self.assertTrue(self.editor(mode="apply", ticket=self.scan()["ticket"], index=0)["ok"])
        self.assertEqual(self.service.heartbeat()["state"], "offline")
        self.agent.device_scan["issued"] -= 121
        self.assertEqual(self.service.heartbeat()["issue"], "SELECTION_EXPIRED")
        self.assertEqual(self.editor_session("login")["code"], "SELECTION_EXPIRED")
        self.handle.login.assert_not_called()

    def test_path_change_needs_readback_and_errors_exclude_vendor_details(self):
        self.setup_gateway()
        self.device.set_gateway_and_address.side_effect = Exception("private")
        result = self.editor(mode="apply", ticket=self.scan()["ticket"], index=0)
        self.assertEqual(result["code"], "DEVICE_PATH_SET_FAILED")
        self.assertNotIn("private", str(result))
        self.device.set_gateway_and_address.side_effect = None
        self.assertEqual(self.editor(mode="apply", ticket=self.scan()["ticket"], index=0)["code"],
                         "ROUTE_READBACK_FAILED")
        self.gateway.get_cached_network_scan_result.side_effect = Exception("private")
        result = self.editor(mode="apply", ticket=self.scan()["ticket"], index=0)
        self.assertEqual(result["code"], "SCAN_CHECK_FAILED")
        self.assertNotIn("private", str(result))
        self.handle.login.assert_not_called()

    def credential_fixture(self):
        self.agent.use_sp15_manager = True
        self.agent._login_count = lambda: len(self.apps)
        self.agent.online.set_specific_credentials = Mock()
        prompt = Mock(token="opaque", pipe_id="pipe")
        prompt.expired.return_value = False
        factory = patch("codesys_anywhere_bridge.credential_prompt.CredentialPrompt", return_value=prompt)
        factory.start()
        self.addCleanup(factory.stop)
        return prompt

    def device_auth(self, selected=False):
        from unittest.mock import MagicMock
        if selected:
            self.sp18_empty_cache()
            self.assertTrue(self.editor(mode="apply", ticket=self.scan()["ticket"], index=0)["ok"])
            self.service.summary()
        prompt = self.credential_fixture()
        class Modes(int):
            def GetType(self):
                return NS(GetEnumNames=lambda: ["CurrentProjectSession"])
        self.agent.online.auth_fallback_modes = Modes(7)
        sys.modules["System"].Enum = NS(Parse=lambda t, n: Modes(1), ToObject=lambda t, v: Modes(v))
        connection = MagicMock(device=self.device, connected=False, shared_connected=False)
        self.agent.online.create_online_device = MagicMock()
        self.agent.online.create_online_device.return_value.__enter__.return_value = connection
        return connection, prompt

    def test_plain_device_reuses_session_without_prompt_and_only_keep(self):
        connection, prompt = self.device_auth()
        def connect():
            self.assertEqual(self.agent.online.auth_fallback_modes, 1)
            connection.connected = True
        connection.connect.side_effect = connect
        result = self.editor_session("prompt", operation="auto_login", channel="editor")["data"]
        self.assertTrue(result["editorOwned"] and result["readable"])
        self.agent.online.create_online_device.assert_called_once_with(self.device)
        self.assertEqual(self.agent.online.auth_fallback_modes, 7)
        self.handle.login.assert_called_once_with(3, False)
        self.handle.start.assert_not_called()
        self.agent.online.set_specific_credentials.assert_not_called()
        connection.set_credentials_for_initial_user.assert_not_called()
        self.assertIsNone(self.service.prompt)

    def test_mcp_auto_login_requires_existing_approval_and_does_not_prompt_on_success(self):
        connection, prompt = self.device_auth()
        connection.connected = True
        with self.assertRaisesRegex(AgentError, "LOCAL_APPROVAL_REQUIRED"):
            self.request("prompt", operation="auto_login", channel="terminal")
        connection.connect.assert_not_called()
        self.approve()
        result = self.request("prompt", operation="auto_login", channel="terminal")
        self.assertTrue(result["lease"] and result["owned"] and not result["editorOwned"])
        self.assertIsNone(self.service.prompt)
        self.handle.start.assert_not_called()

    def test_initial_admin_is_separate_from_existing_credentials_and_cancel(self):
        connection, prompt = self.device_auth(True)
        connection.connect.side_effect = Exception("private")
        begin = self.editor_session("prompt", operation="auto_login", channel="editor")["data"]
        self.assertTrue(begin["canSetup"])
        connection.set_credentials_for_initial_user.assert_not_called()
        self.assertTrue(self.editor(mode="cancel", prompt=begin["prompt"])["ok"])
        connection.set_credentials_for_initial_user.assert_not_called()
        self.assertTrue(self.editor_session("prompt", operation="auto_login", channel="editor")["ok"])
        prompt.take.return_value = ["existing", "short"]
        self.assertTrue(self.editor(mode="finish", prompt="opaque")["ok"])
        connection.set_credentials_for_initial_user.assert_not_called()
        self.assertEqual(self.agent.online.auth_fallback_modes, 7)

    def test_initial_admin_requires_local_confirmation_and_strength(self):
        connection, prompt = self.device_auth(True)
        for fields, code in [(["u", "weak", "initial-confirmed"], "SETUP_WEAK_PASSWORD"),
                             (["u", "TestValue2!", "other"], "SETUP_UNAVAILABLE")]:
            self.assertTrue(self.editor_session("prompt", operation="auto_login", channel="editor")["ok"])
            prompt.take.return_value = fields
            self.assertEqual(self.editor(mode="finish", prompt="opaque")["code"], code)
            self.assertEqual(fields, [])
        connection.set_credentials_for_initial_user.assert_not_called()
        self.handle.login.assert_not_called()

    def test_setup_then_keep_only_after_explicit_confirmation_in_terminal(self):
        connection, prompt = self.device_auth(True)
        self.approve()
        result = self.request("prompt", operation="auto_login", channel="terminal")
        self.assertNotIn("pipe", result)
        prompt.take.return_value = ["user", "Demo-0123456", "initial-confirmed"]
        connection.connect.side_effect = lambda: setattr(connection, "connected", True)
        done = self.service.request(dict(mode="finish", prompt=result["prompt"]))
        self.assertTrue(done["owned"] and not done["editorOwned"])
        self.assertNotIn("Demo-", str(done))
        connection.set_credentials_for_initial_user.assert_called_once_with("user", "Demo-0123456", True, False)
        self.handle.login.assert_called_once_with(3, False)
        self.handle.start.assert_not_called()

    def test_setup_after_a_changed_or_expired_selection_never_calls_device(self):
        connection, prompt = self.device_auth(True)
        begin = self.editor_session("prompt", operation="auto_login", channel="editor")["data"]
        self.assertIn("Test [00F7]", begin["label"])
        self.service.selected_at -= 121
        prompt.take.return_value = ["user", "Demo-0123456", "initial-confirmed"]
        self.assertEqual(self.editor(mode="finish", prompt="opaque")["code"], "SELECTION_EXPIRED")
        self.assertFalse(self.editor_session("prompt", operation="auto_login", channel="editor")["data"]["canSetup"])
        prompt.take.return_value = ["user", "Demo-0123456", "initial-confirmed"]
        self.assertEqual(self.editor(mode="finish", prompt="opaque")["code"], "SETUP_UNAVAILABLE")
        connection.set_credentials_for_initial_user.assert_not_called()
        self.handle.login.assert_not_called()

    def test_initial_user_rejection_never_retries_or_discloses_input(self):
        connection, prompt = self.device_auth(True)
        self.assertTrue(self.editor_session("prompt", operation="auto_login", channel="editor")["ok"])
        prompt.take.return_value = ["user", "Demo-0123456", "initial-confirmed"]
        connection.connect.side_effect = Exception("private")
        failure = self.editor(mode="finish", prompt="opaque")
        self.assertEqual(failure["code"], "SETUP_NOT_CONFIRMED")
        self.assertNotIn("private", str(failure))
        self.assertEqual(self.agent.online.auth_fallback_modes, 7)
        connection.set_credentials_for_initial_user.assert_called_once()
        self.handle.login.assert_not_called()

    def test_no_initial_user_api_no_setup_and_no_retry_on_timeout(self):
        connection, prompt = self.device_auth(True)
        connection.set_credentials_for_initial_user = None
        self.assertFalse(self.editor_session("prompt", operation="auto_login", channel="editor")["data"]["canSetup"])
        self.editor(mode="cancel", prompt="opaque")
        connection.connect.side_effect = type("TimeoutException", (Exception,), {})()
        self.assertEqual(self.editor_session("prompt", operation="auto_login", channel="editor")["code"],
                         "DEVICE_UNREACHABLE")
        self.assertIsNone(self.service.prompt)
        self.handle.login.assert_not_called()

    def test_mcp_terminal_scopes_credential_to_one_approved_login(self):
        prompt = self.credential_fixture()
        with self.assertRaisesRegex(AgentError, "LOCAL_APPROVAL_REQUIRED"):
            self.request("prompt", channel="terminal", operation="login")
        self.approve()
        with self.assertRaisesRegex(AgentError, "INVALID_REQUEST"):
            self.request("prompt", channel="editor", operation="login")
        begin = self.request("prompt", channel="terminal", operation="login")
        self.assertNotIn("pipe", begin)
        self.assertTrue(begin["waiting"])
        self.assertEqual(self.editor(mode="finish", prompt="opaque")["code"], "PROMPT_EXPIRED")
        finish = dict(mode="finish", prompt="opaque")
        prompt.take.side_effect = [None, ["demo", "never-echo"]]
        self.assertTrue(self.service.request(finish)["waiting"])
        self.handle.login.assert_not_called()
        result = self.service.request(finish)
        self.assertNotIn("never-echo", str(result))
        self.assertTrue(result["readable"] and result["lease"] and not result["editorOwned"])
        self.handle.login.assert_called_once_with(3, False)
        self.handle.start.assert_not_called()
        calls = self.agent.online.set_specific_credentials.call_args_list
        self.assertEqual([x.args for x in calls], [(self.device, "demo", "never-echo"), (self.device, None)])
        prompt.close.assert_called_once()
        with self.assertRaisesRegex(AgentError, "PROMPT_EXPIRED"):
            self.service.request(finish)

    def test_editor_prompt_clears_on_login_exception_and_does_not_echo_vendor_text(self):
        prompt = self.credential_fixture()
        prompt.take.return_value = ["demo", "private"]
        self.handle.login.side_effect = Exception("private")
        result = self.editor_session("prompt", operation="login", channel="editor")
        self.assertEqual(result["data"]["pipe"], "pipe")
        failure = self.editor(mode="finish", prompt="opaque")
        self.assertEqual(failure["code"], "DEVICE_LOGIN_FAILED")
        self.assertNotIn("private", str(failure))
        self.agent.online.set_specific_credentials.assert_called_with(self.device, None)
        self.assertFalse(self.service.approved())

    def test_prompt_cancel_expire_and_target_switch_denied_before_setting_credentials(self):
        prompt = self.credential_fixture()
        def begin():
            self.assertTrue(self.editor_session("prompt", operation="login", channel="editor")["ok"])
        begin()
        self.assertTrue(self.editor(mode="cancel", prompt="opaque")["ok"])
        begin()
        prompt.expired.return_value = True
        self.service.heartbeat()
        self.assertEqual(self.editor(mode="finish", prompt="opaque")["code"], "PROMPT_EXPIRED")
        prompt.expired.return_value = False
        begin()
        prompt.take.return_value = ["demo", "fixture"]
        self.device.get_address = lambda: "00FE"
        self.assertEqual(self.editor(mode="finish", prompt="opaque")["code"], "ONLINE_TARGET_CHANGED")
        self.agent.online.set_specific_credentials.assert_not_called()
        self.handle.login.assert_not_called()
        self.assertEqual(prompt.close.call_count, 3)

    def test_login_without_download_read_and_own_logout(self):
        self.approve()
        ticket = self.service.request({"mode": "status"})["ticket"]
        self.service.request({"mode": "status"})  # concurrent VS Code status query
        result = self.service.request(dict(mode="login", ticket=ticket))
        self.assertEqual(result["target"], "device")
        self.assertTrue(result["readable"])
        self.service.check_read()
        self.handle.login.assert_called_once_with(3, False)
        self.handle.start.assert_not_called()
        with self.assertRaisesRegex(AgentError, "EXPIRED"):
            self.service.request(dict(mode="login", ticket=ticket))
        with self.assertRaisesRegex(AgentError, "NOT_OWNED"):
            self.request("logout", lease="other")
        self.assertFalse(self.request("logout", lease=result["lease"])["owned"])
        self.handle.logout.assert_called_once_with()

    def test_manual_login_or_reused_id_is_never_released(self):
        self.approve()
        token = self.request("login")["lease"]
        self.detach()
        self.attach()
        self.assertNotIn("lease", self.request("login"))
        with self.assertRaisesRegex(AgentError, "NOT_OWNED"):
            self.request("logout", lease=token)
        self.handle.logout.assert_not_called()
        self.assertTrue(self.service.summary()["readable"])
        self.request("revoke")
        self.assertFalse(self.service.summary()["readable"])
        with self.assertRaisesRegex(AgentError, "LOCAL_APPROVAL_REQUIRED"):
            self.service.check_read()

    def test_revoke_does_not_report_success_on_profile_read_failure(self):
        self.approve()
        ticket = self.service.request({"mode": "status"})["ticket"]
        with patch.object(access, "read_json_file", side_effect=IOError("unavailable")):
            with self.assertRaises(AgentError) as error:
                self.service.request(dict(mode="revoke", ticket=ticket))
        self.assertEqual(error.exception.code, "ONLINE_OPERATION_FAILED")
        self.assertTrue(self.service.approved())

    def test_dirty_project_allows_only_revocation_and_keeps_manual_session(self):
        self.approve()
        self.attach()
        stop = self.service.state["stop_watch"] = Mock()
        self.project.dirty = True
        status = self.service.request({"mode": "status"})
        self.assertEqual(status["state"], "unknown")
        self.assertFalse(status["readable"])
        self.project.dirty = False
        with self.assertRaisesRegex(AgentError, "SAVE_PROJECT_FIRST"):
            self.service.request(dict(mode="login", ticket=status["ticket"]))
        self.project.dirty = True
        self.assertFalse(self.request("revoke")["approved"])
        self.project.dirty = False
        self.assertFalse(self.service.summary()["readable"])
        stop.assert_called_once_with()
        self.handle.logout.assert_not_called()
        self.handle.login.assert_not_called()

    def test_changed_route_mode_or_program_blocks_reads(self):
        self.approve()
        self.attach()
        self.app.is_uptodate = False
        self.assertFalse(self.service.summary()["readable"])
        with self.assertRaisesRegex(AgentError, "STALE"):
            self.service.check_read()
        self.app.is_uptodate = True
        self.device.get_address = lambda: "00BE"
        with self.assertRaisesRegex(AgentError, "TARGET_CHANGED"):
            self.service.check_read()
        self.device.get_simulation_mode = lambda: True
        with self.assertRaisesRegex(AgentError, "TARGET_CHANGED"):
            self.service.check_read()
        self.assertFalse(access.OnlineAccess(self.agent, {}).approved())

    def test_stop_is_never_turned_into_start(self):
        self.device.get_simulation_mode = lambda: True
        self.service = access.OnlineAccess(self.agent, {})
        self.approve()
        self.handle.application_state = "stop"
        result = self.request("login")
        self.assertEqual(result["issue"], "PROGRAM_NOT_RUNNING")
        self.assertFalse(result["readable"])
        self.handle.start.assert_not_called()
        self.handle.stop.assert_not_called()

    def test_observation_cannot_switch_target_kind(self):
        key = Identity("p", "d", "a", "session", "code")
        obs = DeviceObservation(key, False, True, 1, True, {"Main.x": "data"})
        grant = ReadGrant(obs, ["Main.x"], "snapshot", 0, 500)
        grant.check(obs, ["Main.x"], "snapshot", 1)
        with self.assertRaisesRegex(AgentError, "IDENTITY_CHANGED"):
            grant.check(Observation(key, True, True, 1, True, obs.symbols), ["Main.x"], "snapshot", 2)

    def test_saved_device_uses_parent_chain_and_still_checks_the_live_route(self):
        self.app.parent = NS(parent=self.device)
        self.device.get_children = Mock(side_effect=AssertionError("unexpected subtree scan"))
        self.approve()
        self.attach()
        self.service.check_read()
        self.assertTrue(self.service.heartbeat()["readable"])
        self.device.get_address = lambda: "00FF"
        with self.assertRaisesRegex(AgentError, "ONLINE_TARGET_CHANGED"):
            self.service.check_read()
        self.device.get_children.assert_not_called()

    def test_device_watch_heartbeat_only_matches_while_readable(self):
        self.agent.use_sp15_manager = True
        self.agent._login_count = lambda: len(self.apps)
        self.project.xml_format = "sp15_lines"
        self.approve()
        self.attach()
        self.agent.watch_launcher = lambda: {"session": "device-session"}
        self.agent._launch_watch()
        self.assertEqual(self.agent.build_status_payload()["watchSession"], "device-session")
        self.app.is_uptodate = False
        self.assertIsNone(self.agent.build_status_payload()["watchSession"])
        self.detach()
        self.assertIsNone(self.agent.build_status_payload()["watchSession"])
        self.app.is_uptodate = True
        self.attach()
        self.assertIsNone(self.agent.build_status_payload()["watchSession"])

    def test_read_only_host_discards_device_batch_if_route_changes_during_read(self):
        # Fake only the IDE and CLR boundary. Exercise the resident reader,
        # declaration expansion and grant checks on a non-write-compatible host.
        from codesys_anywhere_bridge import sp15_reader
        from codesys_anywhere_bridge.resident import ResidentBridge
        from codesys_anywhere_bridge.watch_symbols import POU

        self.agent.system.version = "3.5.12.0"
        self.agent.system.ui_present = True
        service = access.OnlineAccess(self.agent, {})
        atomic_write_json(service.file, service.binding)
        self.attach()
        native = self.apps[0]
        native.ApplicationState, native.CodeId, native.DataId = "run", "code", "data"
        native.OnlineDevice = NS(AreStatusAndMonitoringUpdatesSuspended=False, MonitoringIntervalTicks=250)
        service.contract.Assembly.GetType = lambda name: NS(
            GetProperty=service.contract.GetProperty, IsInstanceOfType=lambda obj: obj is native.OnlineDevice)
        sys.modules["System"].Array = {str: list}
        sys.modules["System"].String = str
        main = NS(type=POU, guid="main", get_name=lambda: "Main", get_children=lambda deep: [],
                  textual_declaration=NS(text="PROGRAM Main VAR Bits : ARRAY[0..1] OF WORD; END_VAR"))
        self.app.get_children = lambda deep: [main]
        bridge = ResidentBridge(os.path.join(self.root, "watch"), self.agent.projects,
                                self.agent.system, self.agent.online)
        bridge.approved_reader, bridge.session_handle = service, self.handle
        self.assertFalse(bridge._write_compatible())
        with patch.object(sp15_reader, "_bind_sp15_applications", return_value=(service.query, service.contract)):
            bridge.arm(lambda: 0)
        self.addCleanup(bridge.job.close)
        params = dict(session=bridge.job.arm, names=["Main.Bits[1]"])
        self.handle.read_values.return_value = ["WORD#16#A5_00"]
        self.assertEqual(bridge.job.request("watch_inline", params)["values"], {"Main.Bits[1]": 42240})

        def switch_route(paths):
            self.device.get_address = lambda: "00BE"
            return ["1"]
        self.handle.read_values.side_effect = switch_route
        with self.assertRaisesRegex(AgentError, "ONLINE_TARGET_CHANGED"):
            bridge.job.request("watch_inline", params)
        with self.assertRaisesRegex(AgentError, "ONLINE_TARGET_CHANGED"):
            bridge.job.request("watch_inline", params)
        self.assertEqual(self.handle.read_values.call_count, 2)
        self.handle.login.assert_not_called()
        self.handle.logout.assert_not_called()

    def test_fast_external_relogin_retires_reader_even_if_session_id_is_reused(self):
        self.agent.use_sp15_manager = True
        self.agent._login_count = lambda: len(self.apps)
        self.project.xml_format = "sp15_lines"
        self.approve()
        self.attach()
        self.agent.watch_launcher = lambda: {"session": "device-session"}
        self.agent._launch_watch()
        stop = self.service.state["stop_watch"] = Mock()
        self.detach()
        self.attach()
        status = self.agent.build_status_payload()
        self.assertTrue(status["onlineAccess"]["readable"])
        self.assertIsNone(status["watchSession"])
        stop.assert_called_once_with()
        self.handle.logout.assert_not_called()
        self.agent.watch_launcher = lambda: {"session": "new-session"}
        self.agent._launch_watch()
        self.assertEqual(self.agent.build_status_payload()["watchSession"], "new-session")

    def test_relogin_during_watch_launch_cannot_publish_old_reader(self):
        self.approve()
        self.attach()
        stop = self.service.state["stop_watch"] = Mock()
        def launch():
            self.detach()
            self.attach()
            return {"session": "stale"}
        self.agent.watch_launcher = launch
        with self.assertRaisesRegex(AgentError, "IDENTITY_CHANGED"):
            self.agent._launch_watch()
        stop.assert_called_once_with()
        self.assertIsNone(self.service.watch)
        self.handle.logout.assert_not_called()

    def test_device_errors_do_not_send_operators_to_simulation(self):
        self.project.dirty = True
        self.assertEqual(self.service.heartbeat()["issue"], "SAVE_PROJECT_FIRST")
        self.project.dirty = False
        self.agent.online_issue = "NO_PROJECT_OPEN"
        self.agent.online_access = None
        self.project.xml_format = "sp15_lines"
        self.assertEqual(self.agent.build_status_payload()["onlineIssue"], "ONLINE_RELOAD_REQUIRED")

    def test_changed_parent_cannot_reuse_approval(self):
        other = NS(guid="another", get_children=lambda deep: [self.app])
        self.app.parent = other
        self.device.get_children = lambda deep: []
        self.project.get_children = lambda deep: [self.device, other]
        with self.assertRaisesRegex(AgentError, "ONLINE_TARGET_CHANGED"):
            self.request("login")
        self.handle.login.assert_not_called()

    def test_idle_ticks_throttle_status_only_and_detect_clock_rollback(self):
        self.agent._last_online_beat = 100
        with patch.object(self.agent, "write_heartbeat") as beat:
            for now in (100.1, 100.2, 100.3, 100.5, 99):
                with patch("codesys_anywhere_bridge.bridge_core.time.time", return_value=now):
                    self.agent.process_pending_requests()
            self.assertEqual(beat.call_count, 2)

    def test_incomplete_monitor_contract_refuses_before_login(self):
        self.service.contract.Assembly.GetType = lambda name: None
        with self.assertRaisesRegex(AgentError, "MONITOR_API_UNAVAILABLE"):
            access.OnlineAccess(self.agent, {})
        self.handle.login.assert_not_called()
        self.agent.online.create_online_application.assert_called_once()

    def test_stale_ticket_or_invalid_gateway_is_refused(self):
        self.approve()
        ticket = self.service.request({"mode": "status"})["ticket"]
        issued, blocked, source = self.service.tickets[ticket]
        self.service.tickets[ticket] = (issued - 9, blocked, source)
        with self.assertRaisesRegex(AgentError, "EXPIRED"):
            self.service.request(dict(mode="login", ticket=ticket))
        self.device.get_gateway = lambda: "-" * 36
        with self.assertRaisesRegex(AgentError, "ROUTE_UNVERIFIED"):
            self.request("login")
        self.handle.login.assert_not_called()

    def test_communication_settings_can_supply_a_complete_route(self):
        settings = NS(gateway_guid=self.device.get_gateway(), device_address="00AF",
                      TrackingMode=0, device_name="Demo")
        self.device.get_device_communication_settings = lambda: settings
        self.device.get_gateway = self.device.get_address = None
        self.service = access.OnlineAccess(self.agent, {})
        self.approve()
        self.assertEqual(self.service.route[-2:], ("Name", "Demo"))
        settings.device_name = "Other"
        with self.assertRaisesRegex(AgentError, "ONLINE_TARGET_CHANGED"):
            self.request("login")
        self.handle.login.assert_not_called()

    def test_disagreement_or_placeholder_route_rejected(self):
        settings = NS(gateway_guid=self.device.get_gateway(), device_address="00FF", TrackingMode=1)
        self.device.get_device_communication_settings = lambda: settings
        with self.assertRaisesRegex(AgentError, "DEVICE_ROUTE_UNVERIFIED"):
            self.request("login")
        settings.device_address = "00AF"
        for mode in (0, 4, 5, 99):
            settings.TrackingMode = mode
            with self.assertRaisesRegex(AgentError, "DEVICE_ROUTE_UNVERIFIED"):
                self.request("login")
        self.handle.login.assert_not_called()

    def test_version_candidates_and_missing_route(self):
        for version in ["3.5.10.0", "CODESYS V3.5.15.40", "3.5.22.1"]:
            self.assertTrue(access.supported_version(version))
        for version in ["3.5.9.0", "unknown", "3.5.15.40 (MockRuntime)", "3.5.23.0"]:
            self.assertFalse(access.supported_version(version))
        self.device.get_address = lambda: ""
        with self.assertRaisesRegex(AgentError, "ROUTE_UNVERIFIED"):
            self.service.check_read()
