import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyOptionalPlatformLicenseEvidence } from '../scripts/verify-optional-platform-license-evidence.mjs'

const identity = {
  package: '@example/native-darwin-arm64',
  version: '1.2.3',
  lock_path: 'node_modules/@example/native-darwin-arm64',
  lock_flags: 'optional;os=darwin;cpu=arm64',
  sbom_license: 'MIT',
  cached_npm_license: 'MIT',
  metadata_matches_sbom: 'true',
  metadata_query: 'npm view <package>@<version> license --offline --json --userconfig=/dev/null',
  review_date: '2026-12-22',
}

function csv(rows) {
  const headers = Object.keys(rows[0])
  const line = (values) => values.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(',')
  return `${line(headers)}\n${rows.map((row) => line(headers.map((header) => row[header]))).join('\n')}\n`
}

function fixture(inventory = identity, evidence = identity, sbomLicense = 'MIT') {
  return {
    lock: { packages: { [identity.lock_path]: {
      name: identity.package, version: identity.version, optional: true, os: ['darwin'], cpu: ['arm64'],
    } } },
    sbom: { components: [{ group: '@example', name: 'native-darwin-arm64', version: identity.version,
      licenses: [{ license: { id: sbomLicense } }] }] },
    inventoryCsv: csv([{ ...inventory, manifest_present: 'no', sbom_license_labels: inventory.sbom_license }]),
    evidenceCsv: csv([evidence]),
  }
}

test('accepts an exact optional platform package license row matching lockfile and SBOM', () => {
  assert.deepEqual(verifyOptionalPlatformLicenseEvidence(fixture()), { identities: 1, matched: 1 })
})

test('rejects evidence for a stale package version', () => {
  const input = fixture()
  input.evidenceCsv = csv([{ ...identity, version: '1.2.2' }])
  assert.throws(() => verifyOptionalPlatformLicenseEvidence(input), /stale_or_mismatched_license_evidence/)
})

test('rejects lock metadata that no longer identifies an optional platform package', () => {
  const input = fixture()
  input.lock.packages[identity.lock_path].optional = false
  assert.throws(() => verifyOptionalPlatformLicenseEvidence(input), /license_inventory_lock_mismatch/)
})

test('rejects stale OS or CPU selectors even when the package remains optional', () => {
  const input = fixture()
  input.lock.packages[identity.lock_path].cpu = ['x64']
  assert.throws(() => verifyOptionalPlatformLicenseEvidence(input), /license_inventory_lock_mismatch/)
})

test('rejects SBOM license labels that drift from the local inventory', () => {
  assert.throws(() => verifyOptionalPlatformLicenseEvidence(fixture(identity, identity, 'Apache-2.0')),
    /license_inventory_sbom_mismatch/)
})

test('rejects cached metadata labels that differ from the SBOM label', () => {
  const input = fixture()
  input.evidenceCsv = csv([{ ...identity, cached_npm_license: 'ISC' }])
  assert.throws(() => verifyOptionalPlatformLicenseEvidence(input), /stale_or_mismatched_license_evidence/)
})

test('rejects omitted and duplicate evidence identities', () => {
  const input = fixture()
  input.evidenceCsv = csv([{ ...identity, package: '@example/other' }])
  assert.throws(() => verifyOptionalPlatformLicenseEvidence(input), /stale_or_mismatched_license_evidence/)
  input.evidenceCsv = csv([identity, identity])
  assert.throws(() => verifyOptionalPlatformLicenseEvidence(input), /duplicate_license_evidence_identity/)
})
