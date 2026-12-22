"""uv audit findings pass only as advisories of packages Home Assistant pins exactly."""

import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import check_uv_audit as audit

# Trimmed uv audit JSON report of uv.lock with homeassistant 2026.10.3, recorded
# with uv 0.13.4 by CI on 2026-10-30. It reports each of 18 advisories twice, as
# a GHSA record and as a PYSEC record whose aliases name that GHSA.
FIXTURE = Path(__file__).with_name("uv-audit-2026-10-30.json")
# The Pillow 12.3.0 exception that held while the fixture was recorded. The
# recorded-report tests run main() with it, because the script no longer lists it.
RECORDED_EXCEPTIONS = {
    ("pillow", "12.3.0"): frozenset(v["id"] for v in json.loads(FIXTURE.read_text())["vulnerabilities"])
}
EXCEPTIONS = {("pillow", "12.3.0"): frozenset({"GHSA-a", "GHSA-b"})}
PINS = audit.exact_pins(["Pillow==12.3.0", "certifi>=2021.5.30"])
HOME_ASSISTANT = ["Pillow==12.3.0", "uv==0.13.5", "certifi>=2021.5.30"]


def finding(name, version, identifier):
    return {"dependency": {"name": name, "version": version}, "id": identifier}


def report(*vulnerabilities):
    return {"schema": {"version": "preview"}, "vulnerabilities": list(vulnerabilities), "adverse_statuses": []}


class UvAuditTests(unittest.TestCase):
    def check(self, data, pins=PINS):
        return audit.problems(data, "2026.10.3", pins, EXCEPTIONS)

    def run_main(self, data, requires_dist=HOME_ASSISTANT, exceptions=RECORDED_EXCEPTIONS, release="2026.10.3"):
        """Run main() on data as report file text, with PyPI answering release and requires_dist."""
        pypi = json.dumps({"info": {"version": release, "requires_dist": requires_dist}}).encode()
        output = io.StringIO()
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "uv-audit.json"
            path.write_text(data)
            with (
                patch.object(sys, "argv", ["check_uv_audit.py", str(path)]),
                patch.object(audit.urllib.request, "urlopen", return_value=io.BytesIO(pypi)) as urlopen,
                patch.dict(audit.EXCEPTIONS, exceptions, clear=True),
                contextlib.redirect_stdout(output),
            ):
                audit.main()
        urlopen.assert_called_once_with(audit.PYPI, timeout=30)
        return output.getvalue()

    def test_pinned_advisories_pass(self):
        data = report(finding("pillow", "12.3.0", "GHSA-a"), finding("Pillow", "12.3.0", "GHSA-b"))
        self.assertEqual(self.check(data), [])

    def test_new_advisory_of_a_pinned_version_fails(self):
        data = report(*(finding("pillow", "12.3.0", i) for i in ("GHSA-a", "GHSA-b", "GHSA-c")))
        self.assertEqual(self.check(data), ["pillow 12.3.0: GHSA-c is not an accepted advisory"])

    def test_other_versions_and_packages_fail(self):
        data = report(
            finding("pillow", "12.3.0", "GHSA-a"),
            finding("pillow", "12.3.0", "GHSA-b"),
            finding("pillow", "12.2.0", "GHSA-a"),
            finding("certifi", "2026.7.22", "GHSA-x"),
        )
        self.assertEqual(
            self.check(data),
            [
                "pillow 12.2.0: GHSA-a is not an accepted advisory",
                "certifi 2026.7.22: GHSA-x is not an accepted advisory",
            ],
        )

    def test_moved_pin_fails(self):
        data = report(finding("pillow", "12.3.0", "GHSA-a"), finding("pillow", "12.3.0", "GHSA-b"))
        for pins in ({}, audit.exact_pins(["Pillow==13.0.0"]), audit.exact_pins(["Pillow>=12.3.0"])):
            with self.subTest(pins=pins):
                self.assertEqual(
                    self.check(data, pins),
                    [
                        "homeassistant 2026.10.3 no longer requires pillow==12.3.0. "
                        "Raise the homeassistant test pin, relock and remove this exception."
                    ],
                )

    def test_stale_exception_fails(self):
        self.assertEqual(
            self.check(report(finding("pillow", "12.3.0", "GHSA-a"))),
            ["pillow 12.3.0: remove the stale exception for GHSA-b"],
        )

    def test_only_unconditional_exact_requirements_are_pins(self):
        self.assertEqual(
            audit.exact_pins(
                [
                    "Pillow==12.3.0",
                    "uv == 0.12.23",
                    "Zope.Interface==7.0",
                    "certifi>=2021.5.30",
                    "foo==1.0; python_version < '3.13'",
                    "bar[extra]==2.0",
                    "baz==3.*",
                ]
            ),
            {"pillow": "12.3.0", "uv": "0.12.23", "zope-interface": "7.0"},
        )

    def test_recorded_report_passes_while_home_assistant_pins_pillow(self):
        output = self.run_main(FIXTURE.read_text())
        self.assertEqual(
            output,
            "59 advisories accepted while homeassistant 2026.10.3 pins them: pillow 12.3.0\n",
        )

    def test_recorded_report_fails_without_the_pillow_exception(self):
        with self.assertRaises(SystemExit) as raised:
            self.run_main(FIXTURE.read_text(), exceptions={})
        lines = raised.exception.code.splitlines()
        self.assertEqual(len(lines), 59)
        self.assertTrue(all(line.startswith("pillow 12.3.0: ") for line in lines))

    def test_clean_report_passes_without_exceptions(self):
        output = self.run_main(json.dumps(report()), ["Pillow==13.0.0"], exceptions={}, release="2026.11.0")
        self.assertEqual(output, "No advisories in uv.lock. The newest homeassistant release is 2026.11.0.\n")

    def test_current_exceptions_require_both_exact_home_assistant_pins(self):
        # The audit reports each orjson advisory under both of its identifiers.
        orjson_ids = {
            "PYSEC-2026-4403", "GHSA-8w9h-qcf8-jg86",
            "PYSEC-2026-4404", "GHSA-gxwc-9pfr-x84p",
            "PYSEC-2026-4405", "GHSA-xx49-6mph-j9xm",
            "PYSEC-2026-4406", "GHSA-x24x-6cph-g679",
        }
        pillow_id = "GHSA-rr9w-vmjp-9cg9"
        self.assertEqual(
            audit.EXCEPTIONS,
            {("orjson", "3.13.0"): orjson_ids, ("pillow", "13.0.0"): {pillow_id}},
        )
        findings = [finding("orjson", "3.13.0", identifier) for identifier in orjson_ids]
        findings.append(finding("pillow", "13.0.0", pillow_id))
        data = json.dumps(report(*findings))
        pins = ["orjson==3.13.0", "Pillow==13.0.0"]
        output = self.run_main(data, pins, exceptions=audit.EXCEPTIONS, release="2026.12.3")
        self.assertEqual(
            output,
            "9 advisories accepted while homeassistant 2026.12.3 pins them: orjson 3.13.0, pillow 13.0.0\n",
        )
        for changed, old_pin in [
            (["orjson==3.13.1", "Pillow==13.0.0"], "orjson==3.13.0"),
            (["orjson==3.13.0", "Pillow==13.0.1"], "pillow==13.0.0"),
        ]:
            with self.subTest(changed=changed):
                with self.assertRaises(SystemExit) as raised:
                    self.run_main(data, changed, exceptions=audit.EXCEPTIONS, release="future")
                self.assertEqual(
                    raised.exception.code,
                    f"homeassistant future no longer requires {old_pin}. "
                    "Raise the homeassistant test pin, relock and remove this exception.",
                )
        for name, version in audit.EXCEPTIONS:
            with self.subTest(package=name):
                other = json.dumps(report(*findings, finding(name, version, "GHSA-new")))
                with self.assertRaises(SystemExit) as raised:
                    self.run_main(other, pins, exceptions=audit.EXCEPTIONS, release="2026.12.3")
                self.assertEqual(raised.exception.code, f"{name} {version}: GHSA-new is not an accepted advisory")

    def test_recorded_report_fails_once_home_assistant_moves_a_pin(self):
        with self.assertRaises(SystemExit) as raised:
            self.run_main(FIXTURE.read_text(), ["Pillow==13.0.0", "uv==0.13.5"])
        self.assertEqual(
            raised.exception.code,
            "homeassistant 2026.10.3 no longer requires pillow==12.3.0. "
            "Raise the homeassistant test pin, relock and remove this exception.",
        )

    def test_recorded_report_with_a_new_advisory_fails(self):
        data = json.loads(FIXTURE.read_text())
        data["vulnerabilities"].append(finding("certifi", "2026.10.19", "GHSA-new"))
        with self.assertRaises(SystemExit) as raised:
            self.run_main(json.dumps(data))
        self.assertEqual(raised.exception.code, "certifi 2026.10.19: GHSA-new is not an accepted advisory")

    def test_uv_0_12_23_is_no_longer_accepted(self):
        data = json.loads(FIXTURE.read_text())
        data["vulnerabilities"].append(finding("uv", "0.12.23", "GHSA-hq85-5cpj-mr62"))
        with self.assertRaises(SystemExit) as raised:
            self.run_main(json.dumps(data))
        self.assertEqual(raised.exception.code, "uv 0.12.23: GHSA-hq85-5cpj-mr62 is not an accepted advisory")

    def test_adverse_statuses_are_warnings(self):
        data = json.loads(FIXTURE.read_text())
        data["adverse_statuses"] = [{"name": "x", "status": "archived", "reason": "100% done"}]
        output = self.run_main(json.dumps(data))
        self.assertTrue(
            output.startswith(
                "::warning title=uv audit adverse package status::"
                '{"name": "x", "reason": "100%25 done", "status": "archived"}\n'
            )
        )
        self.assertIn("59 advisories accepted", output)

    def test_incomplete_report_fails_before_pypi(self):
        for text in ("", "{}", '{"schema": {"version": "preview"}, "vulnerabilities": {}}', "[]"):
            with self.subTest(text=text):
                with (
                    tempfile.TemporaryDirectory() as temp,
                    patch.object(audit.urllib.request, "urlopen") as urlopen,
                ):
                    path = Path(temp) / "uv-audit.json"
                    path.write_text(text)
                    with patch.object(sys, "argv", ["check_uv_audit.py", str(path)]):
                        with self.assertRaises(SystemExit) as raised:
                            audit.main()
                urlopen.assert_not_called()
                self.assertEqual(
                    raised.exception.code,
                    f"{path} is not a complete uv audit report. Check the audit step's log.",
                )

    def test_other_schema_version_fails_before_pypi(self):
        recorded = json.loads(FIXTURE.read_text())
        recorded["schema"]["version"] = "1"
        for data in (recorded, {"schema": {"version": "1"}}, {"schema": {"version": "1"}, "findings": []}):
            with self.subTest(data=list(data)):
                with (
                    tempfile.TemporaryDirectory() as temp,
                    patch.object(audit.urllib.request, "urlopen") as urlopen,
                ):
                    path = Path(temp) / "uv-audit.json"
                    path.write_text(json.dumps(data))
                    with patch.object(sys, "argv", ["check_uv_audit.py", str(path)]):
                        with self.assertRaises(SystemExit) as raised:
                            audit.main()
                urlopen.assert_not_called()
                self.assertEqual(
                    raised.exception.code,
                    f"{path} has uv audit schema version '1', and this script reads only 'preview'. "
                    "Update it for the pinned uv version.",
                )


if __name__ == "__main__":
    unittest.main()
