import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const lock = JSON.parse(fs.readFileSync(path.join(root, 'app/package-lock.json'), 'utf8'))
const bom = JSON.parse(fs.readFileSync(path.join(root, 'app/SBOM.cdx.json'), 'utf8'))
const outputPath = process.argv[2]
  ? path.resolve(root, process.argv[2])
  : path.join(root, 'THIRD_PARTY_PACKAGE_LICENSE_INVENTORY.csv')
const noLocalLicenseFileOutputPath = process.argv[3]
  ? path.resolve(root, process.argv[3])
  : undefined

function csvCell(value) {
  const text = value == null ? '' : String(value)
  return `"${text.replaceAll('"', '""')}"`
}

function packageNameFromLockPath(lockPath) {
  const parts = lockPath.slice(lockPath.lastIndexOf('node_modules/') + 'node_modules/'.length).split('/')
  return parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]
}

function licenseLabel(entry) {
  if (typeof entry.license === 'string') return entry.license
  if (entry.license?.id) return entry.license.id
  if (entry.license?.name) return entry.license.name
  if (entry.license?.expression) return entry.license.expression
  if (entry.expression) return entry.expression
  if (entry.name) return entry.name
  return ''
}

function metadataLicenseLabels(value) {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) {
    return value.map((item) => typeof item === 'string' ? item : item?.type ?? item?.id ?? item?.name ?? item?.expression ?? '').filter(Boolean)
  }
  if (value && typeof value === 'object') {
    const label = value.type ?? value.id ?? value.name ?? value.expression
    return label ? [label] : []
  }
  return []
}

function normalizeLicenseExpression(value) {
  let expression = String(value).trim().replace(/\s+/g, ' ')
  while (expression.startsWith('(') && expression.endsWith(')')) {
    let depth = 0
    let wrapsWholeExpression = true
    for (let index = 0; index < expression.length; index += 1) {
      if (expression[index] === '(') depth += 1
      if (expression[index] === ')') depth -= 1
      if (depth === 0 && index < expression.length - 1) {
        wrapsWholeExpression = false
        break
      }
    }
    if (!wrapsWholeExpression || depth !== 0) break
    expression = expression.slice(1, -1).trim()
  }
  return expression
}

function comparisonStatus(manifest, sbom) {
  const rawManifestLabels = metadataLicenseLabels(manifest).map(String).sort()
  const rawSbomLabels = sbom.map(String).sort()
  const manifestLabels = rawManifestLabels.map(normalizeLicenseExpression).sort()
  const sbomLabels = rawSbomLabels.map(normalizeLicenseExpression).sort()
  if (!manifestLabels.length && !sbomLabels.length) return 'both_missing'
  if (!manifestLabels.length) return 'manifest_missing'
  if (!sbomLabels.length) return 'sbom_missing'
  if (JSON.stringify(rawManifestLabels) === JSON.stringify(rawSbomLabels)) return 'match'
  if (JSON.stringify(manifestLabels) === JSON.stringify(sbomLabels)) return 'format_only'
  return 'review_needed'
}

const sbomLicenses = new Map()
for (const component of bom.components ?? []) {
  const name = component.group ? `${component.group}/${component.name}` : component.name
  const key = `${name}@${component.version ?? ''}`
  const labels = (component.licenses ?? []).map(licenseLabel).filter(Boolean)
  const found = sbomLicenses.get(key) ?? { components: 0, labels: new Set() }
  found.components += 1
  for (const label of labels) found.labels.add(label)
  sbomLicenses.set(key, found)
}

const headers = [
  'lock_path', 'package', 'version', 'manifest_present', 'manifest_license',
  'lock_flags', 'license_files', 'license_file_sha256', 'sbom_component_matches', 'sbom_license_labels',
  'manifest_sbom_comparison',
]
const rows = [headers]
const noLocalLicenseFileRows = [[
  'package', 'version', 'lock_path', 'lock_flags', 'manifest_license',
  'sbom_license_labels', 'manifest_sbom_comparison', 'review_note',
]]
const inventorySummary = { missingManifestCount: 0, missingManifestOptionalPlatformCount: 0, missingManifestWithSbomLicenseCount: 0 }
for (const [lockPath, locked] of Object.entries(lock.packages ?? {})) {
  if (!lockPath.includes('node_modules/')) continue
  const installPath = path.join(root, 'app', lockPath)
  const manifestPath = path.join(installPath, 'package.json')
  let packageName = packageNameFromLockPath(lockPath)
  let version = locked.version ?? ''
  let manifestLicenses = ''
  let manifestLicenseValue
  let licenseFiles = ''
  let licenseFileHashes = ''
  let manifestPresent = false

  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    manifestPresent = true
    packageName = manifest.name ?? packageName
    version = manifest.version ?? version
    const declaredLicense = manifest.license ?? manifest.licenses
    manifestLicenseValue = declaredLicense
    manifestLicenses = declaredLicense === undefined
      ? ''
      : typeof declaredLicense === 'string'
        ? declaredLicense
        : JSON.stringify(declaredLicense)
    const licenseFileNames = fs.readdirSync(installPath)
      .filter((name) => /^(license|copying|notice)(\.|$|-)/i.test(name))
      .filter((name) => fs.statSync(path.join(installPath, name)).isFile())
      .sort()
    licenseFiles = licenseFileNames.join(';')
    licenseFileHashes = licenseFileNames.map((name) => {
      const contents = fs.readFileSync(path.join(installPath, name))
      const digest = createHash('sha256').update(contents).digest('hex')
      return `${name}:${digest}`
    }).join(';')
  }

  const matches = sbomLicenses.get(`${packageName}@${version}`)
  const lockFlags = [
    locked.optional ? 'optional' : '',
    locked.dev ? 'dev' : '',
    locked.devOptional ? 'devOptional' : '',
    locked.os ? `os=${[].concat(locked.os).join('|')}` : '',
    locked.cpu ? `cpu=${[].concat(locked.cpu).join('|')}` : '',
  ].filter(Boolean).join(';')
  if (!manifestPresent) {
    inventorySummary.missingManifestCount += 1
    if (locked.optional && (locked.os || locked.cpu)) inventorySummary.missingManifestOptionalPlatformCount += 1
    if (matches?.labels.size) inventorySummary.missingManifestWithSbomLicenseCount += 1
  }
  rows.push([
    lockPath,
    packageName,
    version,
    manifestPresent ? 'yes' : 'no',
    manifestLicenses,
    lockFlags,
    licenseFiles,
    licenseFileHashes,
    matches ? String(matches.components) : '0',
    matches ? [...matches.labels].sort().join(';') : '',
    comparisonStatus(manifestLicenseValue, matches ? [...matches.labels] : []),
  ])
  if (manifestPresent && !locked.link && !licenseFiles) {
    noLocalLicenseFileRows.push([
      packageName,
      version,
      lockPath,
      lockFlags,
      manifestLicenses,
      matches ? [...matches.labels].sort().join(';') : '',
      comparisonStatus(manifestLicenseValue, matches ? [...matches.labels] : []),
      'No recognized LICENSE/COPYING/NOTICE file found in installed package directory; metadata labels are not a substitute for legal review.',
    ])
  }
}

fs.writeFileSync(outputPath, `${rows.map((row) => row.map(csvCell).join(',')).join('\n')}\n`)
if (noLocalLicenseFileOutputPath) {
  fs.writeFileSync(noLocalLicenseFileOutputPath, `${noLocalLicenseFileRows.map((row) => row.map(csvCell).join(',')).join('\n')}\n`)
}
const comparisonCounts = {}
for (const row of rows.slice(1)) comparisonCounts[row.at(-1)] = (comparisonCounts[row.at(-1)] ?? 0) + 1
console.log(JSON.stringify({
  output: path.relative(root, outputPath),
  ...(noLocalLicenseFileOutputPath ? { noLocalLicenseFileOutput: path.relative(root, noLocalLicenseFileOutputPath), noLocalLicenseFileEntries: noLocalLicenseFileRows.length - 1 } : {}),
  packageEntries: rows.length - 1,
  ...inventorySummary,
  comparisonCounts,
}))
