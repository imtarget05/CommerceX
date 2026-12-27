import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted && character === '"' && text[index + 1] === '"') {
      cell += '"'
      index += 1
    } else if (character === '"') {
      quoted = !quoted
    } else if (!quoted && character === ',') {
      row.push(cell)
      cell = ''
    } else if (!quoted && character === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (character !== '\r') {
      cell += character
    }
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

test('local license inventory generates valid CSV and compares manifest and SBOM labels', (t) => {
  const outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'commercex-license-inventory-'))
  t.after(() => fs.rmSync(outputDirectory, { recursive: true, force: true }))
  const generatedCsvPath = path.join(outputDirectory, 'inventory.csv')
  const result = spawnSync(process.execPath, ['scripts/inventory-third-party-licenses.mjs', generatedCsvPath], {
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const summary = JSON.parse(result.stdout.trim())
  const [generatedHeaders, ...generatedRows] = parseCsv(fs.readFileSync(generatedCsvPath, 'utf8'))
  const generatedRecords = generatedRows.map((values) => Object.fromEntries(
    generatedHeaders.map((header, index) => [header, values[index]]),
  ))
  // npm installs different optional platform packages on macOS and Linux CI.
  // Every manifest missing on the runner must still be optional/platform-scoped
  // and have a license represented in the SBOM.
  assert.equal(generatedRecords.length, summary.packageEntries)
  assert.equal(generatedRecords.filter((row) => row.manifest_present === 'no').length, summary.missingManifestCount)
  assert.deepEqual(summary.comparisonCounts, Object.fromEntries(generatedRecords.reduce((counts, row) => {
    counts.set(row.manifest_sbom_comparison, (counts.get(row.manifest_sbom_comparison) ?? 0) + 1)
    return counts
  }, new Map())))
  assert.equal(summary.missingManifestOptionalPlatformCount, summary.missingManifestCount)
  assert.equal(summary.missingManifestWithSbomLicenseCount, summary.missingManifestCount)

  const csvRows = parseCsv(fs.readFileSync('THIRD_PARTY_PACKAGE_LICENSE_INVENTORY.csv', 'utf8'))
  const [headers, ...rows] = csvRows
  const records = rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index]])))
  assert.ok(headers.includes('manifest_sbom_comparison'))
  assert.ok(headers.includes('lock_flags'))
  assert.ok(headers.includes('license_file_sha256'))
  const lock = JSON.parse(fs.readFileSync('app/package-lock.json', 'utf8'))
  const installedPaths = Object.keys(lock.packages).filter((entry) => entry.includes('node_modules/'))
  assert.equal(records.length, installedPaths.length)
  assert.deepEqual(new Set(records.map((row) => row.lock_path)), new Set(installedPaths))
  assert.ok(records.some((row) => row.manifest_sbom_comparison === 'match'))
  assert.equal(records.filter((row) => row.manifest_sbom_comparison === 'sbom_missing').length, 0)
  assert.equal(records.filter((row) => row.manifest_sbom_comparison === 'both_missing').length, 0)
  assert.equal(records.filter((row) => row.manifest_sbom_comparison === 'review_needed').length, 0)
  const missingManifests = records.filter((row) => row.manifest_present === 'no')
  assert.ok(missingManifests.length > 0)
  assert.ok(missingManifests.every((row) => row.lock_flags.includes('optional') && /(os|cpu)=/.test(row.lock_flags)))
  assert.ok(missingManifests.every((row) => row.sbom_license_labels.length > 0))
  for (const record of records.filter((row) => row.license_files)) {
    const fileNames = record.license_files.split(';')
    const hashes = record.license_file_sha256.split(';')
    assert.equal(hashes.length, fileNames.length)
    assert.ok(hashes.every((entry, index) => entry.startsWith(`${fileNames[index]}:`) && /^[^:]+:[a-f0-9]{64}$/.test(entry)))
  }
  for (const name of ['busboy', 'exit', 'limiter', 'parent-require', 'streamsearch']) {
    const record = records.find((row) => row.package === name)
    assert.ok(record)
    assert.equal(record.manifest_sbom_comparison, 'match')
    assert.equal(record.sbom_license_labels, 'MIT')
  }
  for (const name of ['@medusajs/admin-sdk', '@medusajs/admin-shared', '@medusajs/admin-bundler',
    '@medusajs/admin-vite-plugin', 'connect-dynamodb']) {
    const record = records.find((row) => row.package === name)
    assert.ok(record)
    assert.equal(record.manifest_sbom_comparison, 'manifest_missing')
    assert.equal(record.sbom_license_labels, 'MIT')
  }
})
