import test from 'node:test'
import assert from 'node:assert/strict'
import { isCompleteNpmAuditReport } from '../scripts/validate-npm-audit-report.mjs'

function report(vulnerabilities = {}, counts = {}) {
  const observed = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }
  for (const vulnerability of Object.values(vulnerabilities)) observed[vulnerability.severity] += 1
  const severityCounts = { ...observed, ...counts, total: counts.total ?? Object.keys(vulnerabilities).length }
  return {
    auditReportVersion: 2,
    vulnerabilities,
    metadata: { vulnerabilities: severityCounts },
  }
}

test('accepts an internally consistent empty npm audit report', () => {
  assert.equal(isCompleteNpmAuditReport(report()), true)
})

test('accepts findings when entry counts and metadata agree by severity', () => {
  const findings = report({
    moderateLeaf: { severity: 'moderate' },
    moderateParent: { severity: 'moderate' },
    criticalDirect: { severity: 'critical' },
  })
  assert.equal(isCompleteNpmAuditReport(findings), true)
})

test('rejects missing or non-object report sections', () => {
  assert.equal(isCompleteNpmAuditReport(null), false)
  assert.equal(isCompleteNpmAuditReport([]), false)
  assert.equal(isCompleteNpmAuditReport({ vulnerabilities: [] }), false)
  assert.equal(isCompleteNpmAuditReport({ vulnerabilities: {} }), false)
})

test('rejects missing or unsupported npm audit report versions', () => {
  const missingVersion = report()
  delete missingVersion.auditReportVersion
  assert.equal(isCompleteNpmAuditReport(missingVersion), false)
  assert.equal(isCompleteNpmAuditReport({ ...report(), auditReportVersion: 1 }), false)
})

test('rejects finding entries that disagree with total or severity metadata', () => {
  const oneModerate = { moderateLeaf: { severity: 'moderate' } }
  assert.equal(isCompleteNpmAuditReport(report(oneModerate, { total: 0 })), false)
  assert.equal(isCompleteNpmAuditReport(report(oneModerate, { moderate: 0 })), false)
  assert.equal(isCompleteNpmAuditReport(report(oneModerate, { high: 1 })), false)
})

test('rejects invalid counts and findings without a recognized severity', () => {
  const negative = report()
  negative.metadata.vulnerabilities.low = -1
  assert.equal(isCompleteNpmAuditReport(negative), false)
  const invalidSeverity = report({ unknown: { severity: 'blocker' } })
  assert.equal(isCompleteNpmAuditReport(invalidSeverity), false)
  const malformedEntry = report()
  malformedEntry.vulnerabilities = { malformed: null }
  assert.equal(isCompleteNpmAuditReport(malformedEntry), false)
})
