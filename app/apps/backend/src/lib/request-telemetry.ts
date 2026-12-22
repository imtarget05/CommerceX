import { randomUUID } from 'node:crypto'
import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { ContainerRegistrationKeys, MedusaError } from '@medusajs/framework/utils'

const UUID_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export type RequestTelemetryEvent = {
  event: 'http_request_finished'
  request_id: string
  method: string
  status_code: number
  http_status_class: string
  duration_ms: number
  outcome: 'completed' | 'aborted'
}

/** Aggregate already-collected structured events without accepting partial or inconsistent records. */
export function summarizeRequestTelemetry(events: RequestTelemetryEvent[]) {
  const requestIds = new Set<string>()
  if (!Array.isArray(events) || events.some((item) => {
    const statusClass = Number.isInteger(item?.status_code) && item.status_code >= 100 && item.status_code <= 599
      ? `${Math.floor(item.status_code / 100)}xx`
      : 'other'
    if (!item || item.event !== 'http_request_finished' || typeof item.request_id !== 'string' || !item.request_id.trim() ||
      typeof item.method !== 'string' || !item.method.trim() ||
      !Number.isInteger(item.status_code) ||
      !Number.isFinite(item.duration_ms) || item.duration_ms < 0 ||
      !['completed', 'aborted'].includes(item.outcome) || item.http_status_class !== statusClass) return true
    if (requestIds.has(item.request_id)) return true
    requestIds.add(item.request_id)
    return false
  })) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, 'invalid_http_request_telemetry_events')
  }
  const completed = events.filter((item) => item.outcome === 'completed')
  const durations = completed.map((item) => item.duration_ms).sort((a, b) => a - b)
  const percentile = (p: number) => durations.length ? durations[Math.ceil(p * durations.length) - 1] : null
  const statusClassCounts = completed.reduce<Record<string, number>>((counts, item) => {
    counts[item.http_status_class] = (counts[item.http_status_class] ?? 0) + 1
    return counts
  }, {})
  return {
    request_count: events.length,
    completed_count: completed.length,
    aborted_count: events.length - completed.length,
    client_error_count: completed.filter((item) => item.status_code >= 400 && item.status_code < 500).length,
    server_error_count: completed.filter((item) => item.status_code >= 500 && item.status_code <= 599).length,
    status_class_counts: statusClassCounts,
    completed_latency_ms: {
      p50: percentile(0.5),
      p95: percentile(0.95),
      p99: percentile(0.99),
    },
  }
}

/** Add a safe correlation ID and log HTTP completion without request data or URL values. */
export function requestTelemetry(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction): void {
  const incoming = req.get('x-request-id')
  const requestId = incoming && UUID_REQUEST_ID.test(incoming) ? incoming : randomUUID()
  const startedAt = process.hrtime.bigint()
  let logged = false

  res.setHeader('x-request-id', requestId)
  res.locals.requestId = requestId
  const logOutcome = (outcome: 'completed' | 'aborted') => {
    if (logged) return
    logged = true
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000
    const event = {
      event: 'http_request_finished',
      request_id: requestId,
      method: req.method,
      status_code: res.statusCode,
      http_status_class: Number.isInteger(res.statusCode) && res.statusCode >= 100 && res.statusCode <= 599
        ? `${Math.floor(res.statusCode / 100)}xx`
        : 'other',
      duration_ms: Number(durationMs.toFixed(3)),
      outcome,
    }
    try {
      req.scope.resolve(ContainerRegistrationKeys.LOGGER).info(JSON.stringify(event))
    } catch {
      // Telemetry must not change the response if the logger is unavailable.
    }
  }

  res.once('finish', () => logOutcome('completed'))
  res.once('close', () => {
    if (!res.writableEnded) logOutcome('aborted')
  })
  next()
}
