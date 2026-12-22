import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

function packageName(lockPath, entry) {
  if (typeof entry.name === 'string' && entry.name.length > 0) return entry.name
  const marker = lockPath.lastIndexOf('node_modules/')
  return marker < 0 ? null : lockPath.slice(marker + 'node_modules/'.length)
}

function lockIdentities(lock) {
  const identities = new Set()
  for (const [location, entry] of Object.entries(lock.packages ?? {})) {
    if (!location || !entry || typeof entry.version !== 'string') continue
    const name = packageName(location, entry)
    if (name) identities.add(`${name}@${entry.version}`)
  }
  return identities
}

function sbomIdentities(sbom) {
  return new Set((sbom.components ?? []).map((component) => {
    const name = component.group ? `${component.group}/${component.name}` : component.name
    return `${name}@${component.version}`
  }))
}

function resolveDependencyLocation(packageLocation, dependencyName, packageLocations) {
  let base = packageLocation
  while (true) {
    const candidate = `${base ? `${base}/` : ''}node_modules/${dependencyName}`
    if (packageLocations.has(candidate)) return candidate
    if (!base) return null
    const marker = base.lastIndexOf('/node_modules/')
    base = marker >= 0 ? base.slice(0, marker) : ''
  }
}

function lockDependencyEdges(lock, componentRefs) {
  const packageLocations = new Set(Object.keys(lock.packages ?? {}))
  const edges = new Set()
  for (const [location, entry] of Object.entries(lock.packages ?? {})) {
    const parentName = packageName(location, entry)
    const parentRef = parentName && entry.version ? componentRefs.get(`${parentName}@${entry.version}`) : null
    if (!parentRef) continue
    const dependencyNames = new Set([
      ...Object.keys(entry.dependencies ?? {}),
      ...Object.keys(entry.optionalDependencies ?? {}),
      ...Object.keys(entry.peerDependencies ?? {}),
    ])
    for (const dependencyName of dependencyNames) {
      const childLocation = resolveDependencyLocation(location, dependencyName, packageLocations)
      if (!childLocation) {
        const isOptionalDependency = Object.hasOwn(entry.optionalDependencies ?? {}, dependencyName)
        const isOptionalPeer = Object.hasOwn(entry.peerDependencies ?? {}, dependencyName) &&
          entry.peerDependenciesMeta?.[dependencyName]?.optional === true
        // npm lockfiles may omit platform-specific optional dependencies and optional peers.
        if (isOptionalDependency || isOptionalPeer) continue
        throw new Error(`package-lock dependency is unresolved: ${location || '<root>'} -> ${dependencyName}`)
      }
      const child = lock.packages[childLocation]
      const childName = packageName(childLocation, child)
      const childRef = childName && child.version ? componentRefs.get(`${childName}@${child.version}`) : null
      if (childRef) edges.add(`${parentRef}\n${childRef}`)
    }
  }
  return edges
}

function sbomDependencyEdges(sbom) {
  return new Set((sbom.dependencies ?? []).flatMap((dependency) =>
    (dependency.dependsOn ?? []).map((childRef) => `${dependency.ref}\n${childRef}`)))
}

function hasLicenseDeclaration(component) {
  return Array.isArray(component.licenses) && component.licenses.some((entry) =>
    typeof entry?.expression === 'string' && entry.expression.trim().length > 0 ||
    typeof entry?.license?.id === 'string' && entry.license.id.trim().length > 0 ||
    typeof entry?.license?.name === 'string' && entry.license.name.trim().length > 0)
}

function componentSources(sbom) {
  const property = sbom.metadata?.properties?.find((item) => item.name === 'cdx:bom:componentSrcFiles')
  if (!property || typeof property.value !== 'string') return []
  return property.value.replace(/\\n/g, '\n').split('\n').map((value) => value.trim()).filter(Boolean)
}

export function verifySbomAgainstLock({ lock, sbom, appDirectory }) {
  const sources = componentSources(sbom)
  if (!sources.includes('package-lock.json')) {
    throw new Error('SBOM component source metadata does not include package-lock.json')
  }
  const missingSources = sources.filter((source) => {
    const absolute = resolve(appDirectory, source)
    return !absolute.startsWith(`${resolve(appDirectory)}${sep}`) || !readable(absolute)
  })
  if (missingSources.length > 0) {
    throw new Error(`SBOM component source file(s) missing or outside app/: ${missingSources.join(', ')}`)
  }

  const componentsWithoutLicense = (sbom.components ?? [])
    .filter((component) => !hasLicenseDeclaration(component))
    .map((component) => component['bom-ref'] ?? component.name)
  if (componentsWithoutLicense.length > 0) {
    throw new Error(JSON.stringify({
      error: 'SBOM components are missing a license id, name, or expression',
      count: componentsWithoutLicense.length,
      components: componentsWithoutLicense.slice(0, 20),
    }))
  }

  const locked = lockIdentities(lock)
  const listed = sbomIdentities(sbom)
  const lockOnly = [...locked].filter((identity) => !listed.has(identity)).sort()
  const sbomOnly = [...listed].filter((identity) => !locked.has(identity)).sort()
  if (lockOnly.length || sbomOnly.length || listed.size !== (sbom.components ?? []).length) {
    throw new Error(JSON.stringify({
      error: 'SBOM component identities do not match package-lock.json',
      lockEntries: Object.keys(lock.packages ?? {}).length,
      lockIdentities: locked.size,
      sbomComponents: (sbom.components ?? []).length,
      sbomIdentities: listed.size,
      lockOnly: lockOnly.slice(0, 20),
      sbomOnly: sbomOnly.slice(0, 20),
    }))
  }
  const componentRefs = new Map((sbom.components ?? []).map((component) => {
    const name = component.group ? `${component.group}/${component.name}` : component.name
    return [`${name}@${component.version}`, component['bom-ref']]
  }))
  const expectedEdges = lockDependencyEdges(lock, componentRefs)
  const listedEdges = sbomDependencyEdges(sbom)
  const missingEdges = [...expectedEdges].filter((edge) => !listedEdges.has(edge))
  if (missingEdges.length > 0) {
    throw new Error(JSON.stringify({
      error: 'SBOM dependency edges omit relationships declared by package-lock.json',
      expectedEdges: expectedEdges.size,
      listedEdges: listedEdges.size,
      missingEdges: missingEdges.slice(0, 20).map((edge) => edge.split('\n')),
    }))
  }
  return {
    lockEntries: Object.keys(lock.packages ?? {}).length,
    components: listed.size,
    dependencyEdges: expectedEdges.size,
    sources,
  }
}

function readable(path) {
  try {
    readFileSync(path)
    return true
  } catch {
    return false
  }
}

function main(appDirectory) {
  const lock = JSON.parse(readFileSync(resolve(appDirectory, 'package-lock.json'), 'utf8'))
  const sbom = JSON.parse(readFileSync(resolve(appDirectory, 'SBOM.cdx.json'), 'utf8'))
  const result = verifySbomAgainstLock({ lock, sbom, appDirectory })
  process.stdout.write(`SBOM lockfile check passed: ${result.components} package/version identities; ${result.dependencyEdges} lock-declared dependency edges covered; sources=${result.sources.join(',')}\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main(resolve(process.argv[2] ?? 'app'))
  } catch (error) {
    process.stderr.write(`SBOM lockfile check failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
