import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifySbomAgainstLock } from '../scripts/verify-commerce-sbom.mjs'

function fixture(source = 'package-lock.json') {
  const appDirectory = mkdtempSync(join(tmpdir(), 'commercex-sbom-'))
  writeFileSync(join(appDirectory, 'package-lock.json'), '{}')
  return {
    appDirectory,
    lock: {
      packages: {
        'apps/backend': { name: '@dtc/backend', version: '0.0.1', dependencies: { '@scope/library': '^1.2.0' } },
        'node_modules/@scope/library': { version: '1.2.3' },
      },
    },
    sbom: {
      metadata: { properties: [{ name: 'cdx:bom:componentSrcFiles', value: source }] },
      components: [
        { group: '@dtc', name: 'backend', version: '0.0.1', 'bom-ref': 'pkg:npm/@dtc/backend@0.0.1', licenses: [{ license: { id: 'MIT' } }] },
        { group: '@scope', name: 'library', version: '1.2.3', 'bom-ref': 'pkg:npm/@scope/library@1.2.3', licenses: [{ license: { id: 'MIT' } }] },
      ],
      dependencies: [{ ref: 'pkg:npm/@dtc/backend@0.0.1', dependsOn: ['pkg:npm/@scope/library@1.2.3'] }],
    },
  }
}

test('accepts matching workspace and scoped dependency identities from the root lockfile', () => {
  const input = fixture()
  try {
    assert.deepEqual(verifySbomAgainstLock(input), {
      lockEntries: 2,
      components: 2,
      dependencyEdges: 1,
      sources: ['package-lock.json'],
    })
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})

test('rejects SBOM metadata that names a missing source lockfile', () => {
  const input = fixture('apps/backend/package-lock.json\\npackage-lock.json')
  try {
    assert.throws(() => verifySbomAgainstLock(input), /source file\(s\) missing/)
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})

test('rejects SBOM source paths that escape the app directory', () => {
  const input = fixture('../outside-lock.json\\npackage-lock.json')
  try {
    assert.throws(() => verifySbomAgainstLock(input), /outside app\//)
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})

test('rejects SBOM metadata without the root lockfile source', () => {
  const input = fixture('apps/backend/package-lock.json')
  try {
    assert.throws(() => verifySbomAgainstLock(input), /does not include package-lock\.json/)
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})

test('rejects stale or extra SBOM package/version identities', () => {
  const input = fixture()
  input.sbom.components[1].version = '1.2.2'
  try {
    assert.throws(() => verifySbomAgainstLock(input), /do not match package-lock\.json/)
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})

test('rejects components without a license identifier, name, or expression', () => {
  const input = fixture()
  input.sbom.components[1].licenses = []
  try {
    assert.throws(() => verifySbomAgainstLock(input), /missing a license id, name, or expression/)
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})

test('rejects an SBOM that omits a dependency edge declared by the lockfile', () => {
  const input = fixture()
  input.sbom.dependencies = [{ ref: 'pkg:npm/@dtc/backend@0.0.1', dependsOn: [] }]
  try {
    assert.throws(() => verifySbomAgainstLock(input), /omit relationships declared by package-lock\.json/)
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})

test('accepts absent optional peers without treating them as missing SBOM edges', () => {
  const input = fixture()
  input.lock.packages['node_modules/@scope/library'].peerDependencies = { optionalPeer: '^1.0.0' }
  input.lock.packages['node_modules/@scope/library'].peerDependenciesMeta = { optionalPeer: { optional: true } }
  try {
    assert.equal(verifySbomAgainstLock(input).dependencyEdges, 1)
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})

test('rejects an unresolved required dependency in the package lock', () => {
  const input = fixture()
  input.lock.packages['apps/backend'].dependencies = { missingLibrary: '^1.0.0' }
  try {
    assert.throws(() => verifySbomAgainstLock(input), /package-lock dependency is unresolved/)
  } finally {
    rmSync(input.appDirectory, { recursive: true, force: true })
  }
})
