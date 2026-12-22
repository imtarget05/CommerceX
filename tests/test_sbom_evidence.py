import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from fix_sbom import verify


class ReviewedLicenses(unittest.TestCase):
    def setUp(self):
        self.bom = json.loads((ROOT / 'app/SBOM.cdx.json').read_text())
        self.lock = json.loads((ROOT / 'app/package-lock.json').read_text())
        self.records = json.loads((ROOT / 'scripts/reviewed-mit-licenses.json').read_text())
        self.component = next(c for c in self.bom['components'] if c.get('purl') in self.records)

    def check(self, apply=False):
        return verify(self.bom, self.lock, self.records, ROOT / 'THIRD_PARTY_LICENSES', apply)

    def test_repository_evidence(self):
        self.assertEqual(self.check(), 0)

    def test_apply_is_opt_in_and_idempotent(self):
        del self.component['licenses']
        with self.assertRaisesRegex(ValueError, 'Missing reviewed'):
            self.check()
        self.assertNotIn('licenses', self.component)
        self.assertEqual(self.check(True), 1)
        self.assertEqual(self.check(True), 0)

    def test_reject_unscoped_licenses(self):
        self.bom['licenses'] = [{'declared': 'MIT'}]
        with self.assertRaisesRegex(ValueError, 'top-level'):
            self.check(True)

    def test_archive_changed(self):
        self.component['hashes'] = []
        with self.assertRaisesRegex(ValueError, 'Archive mismatch'):
            self.check(True)

    def test_conflicting_license_is_never_replaced(self):
        self.component['licenses'] = [{'license': {'id': 'Apache-2.0'}}]
        with self.assertRaisesRegex(ValueError, 'conflict'):
            self.check(True)

    def test_evidence_changed(self):
        self.records[self.component['purl']]['sha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'evidence changed'):
            self.check(True)
