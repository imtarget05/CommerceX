import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const severityNames = ['info', 'low', 'moderate', 'high', 'critical']

export function isCompleteNpmAuditReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report) || report.auditReportVersion !== 2 ||
      !report.vulnerabilities || typeof report.vulnerabilities !== 'object' || Array.isArray(report.vulnerabilities)) {
    return false
  }

  const counts = report.metadata?.vulnerabilities
  if (!counts || severityNames.some((severity) => !Number.isSafeInteger(counts[severity]) || counts[severity] < 0) ||
      !Number.isSafeInteger(counts.total) || counts.total < 0) {
    return false
  }

  const entries = Object.values(report.vulnerabilities)
  const observed = Object.fromEntries(severityNames.map((severity) => [severity, 0]))
  for (const vulnerability of entries) {
    if (!vulnerability || typeof vulnerability !== 'object' || !severityNames.includes(vulnerability.severity)) return false
    observed[vulnerability.severity] += 1
  }

  const severityTotal = severityNames.reduce((sum, severity) => sum + counts[severity], 0)
  return counts.total === severityTotal && counts.total === entries.length &&
    severityNames.every((severity) => counts[severity] === observed[severity])
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = JSON.parse(await readFile(process.argv[2], 'utf8'))
    if (!isCompleteNpmAuditReport(report)) process.exitCode = 1
  } catch {
    process.exitCode = 1
  }
}
