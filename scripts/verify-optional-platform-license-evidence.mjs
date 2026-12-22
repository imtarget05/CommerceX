import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (character === '"') {
        quoted = false
      } else {
        field += character
      }
    } else if (character === '"' && field === '') {
      quoted = true
    } else if (character === ',') {
      row.push(field)
      field = ''
    } else if (character === '\n') {
      row.push(field.replace(/\r$/, ''))
      if (row.some((value) => value !== '')) rows.push(row)
      row = []
      field = ''
    } else {
      field += character
    }
  }
  if (quoted) throw new Error('invalid_license_evidence_csv_quotes')
  if (field || row.length) {
    row.push(field.replace(/\r$/, ''))
    if (row.some((value) => value !== '')) rows.push(row)
  }
  if (rows.length < 1) throw new Error('missing_license_evidence_csv_header')
  const [headers, ...values] = rows
  if (new Set(headers).size !== headers.length) throw new Error('duplicate_license_evidence_csv_header')
  if (values.some((value) => value.length !== headers.length)) throw new Error('invalid_license_evidence_csv_row')
  return values.map((value) => Object.fromEntries(headers.map((header, index) => [header, value[index]])))
}

function packageName(lockPath, entry) {
  if (typeof entry.name === 'string' && entry.name.length > 0) return entry.name
  const marker = lockPath.lastIndexOf('node_modules/')
  return marker < 0 ? null : lockPath.slice(marker + 'node_modules/'.length)
}

function lockFlags(entry) {
  return [
    entry.optional ? 'optional' : '',
    entry.dev ? 'dev' : '',
    entry.devOptional ? 'devOptional' : '',
    entry.os ? `os=${[].concat(entry.os).join('|')}` : '',
    entry.cpu ? `cpu=${[].concat(entry.cpu).join('|')}` : '',
  ].filter(Boolean).join(';')
}

function sbomComponentMap(sbom) {
  const components = new Map()
  for (const component of sbom.components ?? []) {
    const name = component.group ? `${component.group}/${component.name}` : component.name
    const identity = `${name}@${component.version}`
    if (components.has(identity)) throw new Error(`duplicate_sbom_identity:${identity}`)
    const licenses = (component.licenses ?? []).map((item) => item.expression ?? item.license?.id ?? item.license?.name)
      .filter((license) => typeof license === 'string' && license.trim())
    components.set(identity, new Set(licenses))
  }
  return components
}

export function verifyOptionalPlatformLicenseEvidence({ lock, sbom, inventoryCsv, evidenceCsv }) {
  const inventory = parseCsv(inventoryCsv)
  const evidence = parseCsv(evidenceCsv)
  const expected = inventory.filter((row) => row.manifest_present === 'no')
  const columns = ['package', 'version', 'lock_path', 'lock_flags', 'sbom_license', 'cached_npm_license',
    'metadata_matches_sbom', 'metadata_query']
  for (const row of evidence) {
    if (columns.some((column) => !(column in row))) throw new Error('missing_license_evidence_column')
  }
  const evidenceByIdentity = new Map()
  for (const row of evidence) {
    const identity = `${row.package}@${row.version}`
    if (evidenceByIdentity.has(identity)) throw new Error(`duplicate_license_evidence_identity:${identity}`)
    evidenceByIdentity.set(identity, row)
  }
  const components = sbomComponentMap(sbom)
  const expectedIdentities = new Set()
  for (const item of expected) {
    if (!item.lock_path || !item.package || !item.version || !item.lock_flags.includes('optional') ||
        !/(?:^|;)os=|(?:^|;)cpu=/.test(item.lock_flags)) {
      throw new Error(`invalid_optional_platform_inventory_row:${item.package ?? ''}`)
    }
    const identity = `${item.package}@${item.version}`
    const sbomLicense = item.sbom_license_labels
    if (expectedIdentities.has(identity)) throw new Error(`duplicate_optional_platform_inventory_identity:${identity}`)
    expectedIdentities.add(identity)
    const locked = lock.packages?.[item.lock_path]
    if (!locked || locked.version !== item.version || packageName(item.lock_path, locked) !== item.package ||
        !locked.optional || (!locked.os && !locked.cpu) || lockFlags(locked) !== item.lock_flags) {
      throw new Error(`license_inventory_lock_mismatch:${identity}`)
    }
    const componentLicenses = components.get(identity)
    if (!sbomLicense || !componentLicenses || !componentLicenses.has(sbomLicense)) {
      throw new Error(`license_inventory_sbom_mismatch:${identity}:inventory=${sbomLicense ?? ''}:sbom=${[...(componentLicenses ?? [])].join('|')}`)
    }
    const row = evidenceByIdentity.get(identity)
    if (!row || row.lock_path !== item.lock_path || row.lock_flags !== item.lock_flags ||
        row.sbom_license !== sbomLicense || row.cached_npm_license !== sbomLicense ||
        row.metadata_matches_sbom !== 'true' || !row.metadata_query.includes('--offline') ||
        !row.metadata_query.includes('--userconfig=/dev/null')) {
      throw new Error(`stale_or_mismatched_license_evidence:${identity}`)
    }
  }
  const extra = [...evidenceByIdentity.keys()].filter((identity) => !expectedIdentities.has(identity))
  if (extra.length) throw new Error(`extra_license_evidence:${extra.slice(0, 10).join(',')}`)
  return { identities: expectedIdentities.size, matched: evidenceByIdentity.size }
}

function main(repositoryDirectory) {
  const appDirectory = resolve(repositoryDirectory, 'app')
  const result = verifyOptionalPlatformLicenseEvidence({
    lock: JSON.parse(readFileSync(resolve(appDirectory, 'package-lock.json'), 'utf8')),
    sbom: JSON.parse(readFileSync(resolve(appDirectory, 'SBOM.cdx.json'), 'utf8')),
    inventoryCsv: readFileSync(resolve(repositoryDirectory, 'THIRD_PARTY_PACKAGE_LICENSE_INVENTORY.csv'), 'utf8'),
    evidenceCsv: readFileSync(resolve(repositoryDirectory, 'THIRD_PARTY_OPTIONAL_PLATFORM_LICENSES.csv'), 'utf8'),
  })
  process.stdout.write(`Optional platform license evidence passed: ${result.matched} exact package/version metadata labels match lockfile and SBOM\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main(resolve(process.argv[2] ?? '.'))
  } catch (error) {
    process.stderr.write(`Optional platform license evidence failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
