import { EventEmitter } from 'node:events'
import { describe, expect, it, jest } from '@jest/globals'
import { ContainerRegistrationKeys } from '@medusajs/framework/utils'
import middlewareConfig from '../../api/middlewares'
import { requestTelemetry, summarizeRequestTelemetry, type RequestTelemetryEvent } from '../request-telemetry'

function setup(incomingId?: string) {
  const logger = { info: jest.fn() }
  const req = {
    method: 'POST',
    get: jest.fn(() => incomingId),
    scope: { resolve: jest.fn(() => logger) },
  }
  const res = Object.assign(new EventEmitter(), {
    statusCode: 201,
    writableEnded: false,
    locals: {} as Record<string, unknown>,
    setHeader: jest.fn(),
  })
  const next = jest.fn()
  requestTelemetry(req as never, res as never, next as never)
  return { logger, req, res, next }
}

describe('Commerce HTTP request telemetry', () => {
  it('summarizes completed latency and separates client, server, and aborted outcomes', () => {
    const event = (status_code: number, duration_ms: number, outcome: RequestTelemetryEvent['outcome']): RequestTelemetryEvent => ({
      event: 'http_request_finished', request_id: `${status_code}-${duration_ms}-${outcome}`,
      method: 'GET', status_code,
      http_status_class: status_code >= 100 && status_code <= 599 ? `${Math.floor(status_code / 100)}xx` : 'other',
      duration_ms, outcome,
    })
    expect(summarizeRequestTelemetry([
      event(200, 10, 'completed'), event(404, 20, 'completed'),
      event(503, 40, 'completed'), event(200, 99, 'aborted'),
    ])).toEqual({
      request_count: 4,
      completed_count: 3,
      aborted_count: 1,
      client_error_count: 1,
      server_error_count: 1,
      status_class_counts: { '2xx': 1, '4xx': 1, '5xx': 1 },
      completed_latency_ms: { p50: 20, p95: 40, p99: 40 },
    })
  })

  it('returns null percentiles with only aborted events and rejects inconsistent log records', () => {
    const aborted: RequestTelemetryEvent = {
      event: 'http_request_finished', request_id: 'synthetic-aborted', method: 'GET',
      status_code: 200, http_status_class: '2xx', duration_ms: 5, outcome: 'aborted',
    }
    expect(summarizeRequestTelemetry([aborted]).completed_latency_ms).toEqual({ p50: null, p95: null, p99: null })
    expect(() => summarizeRequestTelemetry([
      { ...aborted, outcome: 'completed', status_code: 503, http_status_class: '2xx' } as RequestTelemetryEvent,
    ])).toThrow('invalid_http_request_telemetry_events')
    expect(() => summarizeRequestTelemetry([{
      ...aborted, duration_ms: Number.NaN,
    }])).toThrow('invalid_http_request_telemetry_events')
  })

  it('rejects duplicate request IDs so repeated log records do not inflate aggregates', () => {
    const event: RequestTelemetryEvent = {
      event: 'http_request_finished', request_id: 'synthetic-duplicate', method: 'GET',
      status_code: 200, http_status_class: '2xx', duration_ms: 10, outcome: 'completed',
    }

    expect(() => summarizeRequestTelemetry([event, { ...event }])).toThrow('invalid_http_request_telemetry_events')
  })

  it('counts only standard 5xx response codes as server errors', () => {
    const event = (status_code: number): RequestTelemetryEvent => ({
      event: 'http_request_finished', request_id: `synthetic-${status_code}`, method: 'GET',
      status_code, http_status_class: status_code >= 100 && status_code <= 599 ? `${Math.floor(status_code / 100)}xx` : 'other',
      duration_ms: 1, outcome: 'completed',
    })
    expect(summarizeRequestTelemetry([event(599), event(600)]).server_error_count).toBe(1)
  })

  it('rejects non-integral or non-finite HTTP status codes', () => {
    const event: RequestTelemetryEvent = {
      event: 'http_request_finished', request_id: 'synthetic-invalid-status', method: 'GET',
      status_code: 200, http_status_class: '2xx', duration_ms: 1, outcome: 'completed',
    }
    for (const status_code of [Number.NaN, Number.POSITIVE_INFINITY, 200.5]) {
      expect(() => summarizeRequestTelemetry([{ ...event, status_code, http_status_class: 'other' }])).toThrow(
        'invalid_http_request_telemetry_events',
      )
    }
  })

  it('registers the telemetry middleware for all API methods and slash-prefixed routes', () => {
    const route = middlewareConfig.routes?.find((item) => (item.middlewares ?? []).includes(requestTelemetry))
    expect(route?.methods).toEqual(['ALL'])
    expect(route?.matcher).toBeInstanceOf(RegExp)
    expect((route?.matcher as RegExp).test('/store/products')).toBe(true)
    expect((route?.matcher as RegExp).test('/admin/orders/order_123')).toBe(true)
  })

  it('preserves a safe correlation ID and logs bounded metadata on response finish', () => {
    const requestId = '018f7f34-2be4-7d1b-8b19-2db9e3102e90'
    const { logger, req, res, next } = setup(requestId)
    expect(res.setHeader).toHaveBeenCalledWith('x-request-id', requestId)
    expect(res.locals.requestId).toBe(requestId)
    expect(next).toHaveBeenCalledTimes(1)
    expect(logger.info).not.toHaveBeenCalled()

    res.emit('finish')
    expect(logger.info).toHaveBeenCalledTimes(1)
    const event = JSON.parse(String(logger.info.mock.calls[0]?.[0]))
    expect(event).toMatchObject({
      event: 'http_request_finished', request_id: requestId,
      method: 'POST', status_code: 201, http_status_class: '2xx', outcome: 'completed',
    })
    expect(Number.isFinite(event.duration_ms)).toBe(true)
    expect(Object.keys(event).sort()).toEqual(['duration_ms', 'event', 'http_status_class', 'method', 'outcome', 'request_id', 'status_code'])
    expect(req.scope.resolve).toHaveBeenCalledWith(ContainerRegistrationKeys.LOGGER)
  })

  it('replaces an unsafe request ID and records a disconnected response once', () => {
    const { logger, res, next } = setup('attacker\r\nforged: true')
    const generatedId = String(res.setHeader.mock.calls[0]?.[1])
    expect(generatedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(res.locals.requestId).toBe(generatedId)

    res.emit('close')
    res.emit('close')
    expect(next).toHaveBeenCalledTimes(1)
    expect(logger.info).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(logger.info.mock.calls[0]?.[0]))).toMatchObject({
      request_id: generatedId, outcome: 'aborted', status_code: 201,
    })
  })

  it('does not log a normal close after the response has finished twice', () => {
    const { logger, res } = setup()
    res.writableEnded = true
    res.emit('finish')
    res.emit('close')
    expect(logger.info).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(logger.info.mock.calls[0]?.[0])).outcome).toBe('completed')
  })

  it.each([[404, '4xx'], [503, '5xx']] as Array<[number, string]>)(
    'logs HTTP error class separately from connection completion for status %i', (statusCode, statusClass) => {
      const { logger, res } = setup()
      res.statusCode = statusCode

      res.emit('finish')

      expect(JSON.parse(String(logger.info.mock.calls[0]?.[0]))).toMatchObject({
        status_code: statusCode,
        http_status_class: statusClass,
        outcome: 'completed',
      })
    },
  )

  it('keeps the response path moving if telemetry logging throws', () => {
    const { logger, res, next } = setup()
    logger.info.mockImplementation(() => { throw new Error('synthetic logger failure') })
    expect(() => res.emit('finish')).not.toThrow()
    expect(next).toHaveBeenCalledTimes(1)
  })
})
