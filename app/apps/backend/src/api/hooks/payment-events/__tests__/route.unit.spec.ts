import { createHmac } from 'node:crypto'
import { describe, expect, it, jest } from '@jest/globals'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'

type FakeQueryResult = { rowCount?: number | null; rows: Array<Record<string, unknown>> }
type FakeQuery = (sql: string, params?: unknown[]) => Promise<FakeQueryResult>
type FakeClient = { query: jest.Mock<FakeQuery>; release: jest.Mock<() => void> }
const connect = jest.fn<() => Promise<FakeClient>>()
const Pool = jest.fn(() => ({ connect, query: jest.fn() }))
jest.doMock('pg', () => ({ Pool }))
process.env.DATABASE_URL = 'postgres://127.0.0.1:1/commercex_unit_only'
process.env.PAYMENT_WEBHOOK_SECRET = 'commercex-synthetic-webhook-test-secret'
const { POST } = require('../route') as typeof import('../route')

const secret = 'commercex-synthetic-webhook-test-secret'

function response() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status: jest.fn((code: number) => {
      res.statusCode = code
      return res
    }),
    json: jest.fn((body: unknown) => {
      res.body = body
      return res
    }),
  }
  return res
}

function request(rawBody: Buffer, timestamp = String(Math.floor(Date.now() / 1000)), signature?: string) {
  const headers: Record<string, string> = { 'x-payment-timestamp': timestamp }
  if (signature !== undefined) headers['x-payment-signature'] = signature
  return { rawBody, get: (name: string) => headers[name.toLowerCase()] }
}

function validSignature(rawBody: Buffer, timestamp: string) {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex')}`
}

describe('payment webhook untrusted request boundary', () => {
  it('fails closed when the verifier secret is not configured', async () => {
    process.env.PAYMENT_WEBHOOK_SECRET = ''
    const rawBody = Buffer.from('{"event_id":"evt_test_1","type":"payment.captured"}')
    const res = response()

    await POST(request(rawBody) as unknown as MedusaRequest, res as unknown as MedusaResponse)

    process.env.PAYMENT_WEBHOOK_SECRET = secret
    expect(res.statusCode).toBe(503)
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects a missing or oversized raw body before requesting a database connection', async () => {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const missingRes = response()
    await POST({ rawBody: undefined, get: (name: string) => name === 'x-payment-timestamp' ? timestamp : undefined } as unknown as MedusaRequest,
      missingRes as unknown as MedusaResponse)
    expect(missingRes.statusCode).toBe(400)

    const oversizedBody = Buffer.alloc(256 * 1024 + 1)
    const oversizedRes = response()
    await POST(request(oversizedBody, timestamp, validSignature(oversizedBody, timestamp)) as unknown as MedusaRequest,
      oversizedRes as unknown as MedusaResponse)
    expect(oversizedRes.statusCode).toBe(400)
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects an expired timestamp before requesting a database connection', async () => {
    const rawBody = Buffer.from('{"event_id":"evt_test_1","type":"payment.captured"}')
    const oldTimestamp = String(Math.floor(Date.now() / 1000) - 301)
    const res = response()

    await POST(request(rawBody, oldTimestamp, validSignature(rawBody, oldTimestamp)) as unknown as MedusaRequest,
      res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(401)
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects an invalid HMAC before requesting a database connection', async () => {
    const rawBody = Buffer.from('{"event_id":"evt_test_1","type":"payment.captured"}')
    const res = response()

    await POST(request(rawBody, undefined, `sha256=${'0'.repeat(64)}`) as unknown as MedusaRequest,
      res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(401)
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON and invalid event envelopes after signature verification but before DB access', async () => {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const malformedJson = Buffer.from('{')
    const malformedRes = response()
    await POST(request(malformedJson, timestamp, validSignature(malformedJson, timestamp)) as unknown as MedusaRequest,
      malformedRes as unknown as MedusaResponse)
    expect(malformedRes.statusCode).toBe(400)

    const invalidEnvelope = Buffer.from('[]')
    const envelopeTimestamp = String(Math.floor(Date.now() / 1000))
    const envelopeRes = response()
    await POST(request(invalidEnvelope, envelopeTimestamp, validSignature(invalidEnvelope, envelopeTimestamp)) as unknown as MedusaRequest,
      envelopeRes as unknown as MedusaResponse)
    expect(envelopeRes.statusCode).toBe(400)
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects a signed envelope without event identifiers before requesting a database connection', async () => {
    const rawBody = Buffer.from('{"type":"payment.captured"}')
    const timestamp = String(Math.floor(Date.now() / 1000))
    const res = response()

    await POST(request(rawBody, timestamp, validSignature(rawBody, timestamp)) as unknown as MedusaRequest,
      res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(422)
    expect(connect).not.toHaveBeenCalled()
  })

  it('rejects excessive JSON nesting before requesting a database connection', async () => {
    const nested = `${'['.repeat(66)}null${']'.repeat(66)}`
    const rawBody = Buffer.from(`{"event_id":"evt_test_deep","type":"payment.captured","data":${nested}}`)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const res = response()

    await POST(request(rawBody, timestamp, validSignature(rawBody, timestamp)) as unknown as MedusaRequest,
      res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ message: 'Webhook payload nesting exceeds storage limit' })
    expect(connect).not.toHaveBeenCalled()
  })

  it('accepts a valid signed event after the mocked inbox insert succeeds', async () => {
    const query = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rowCount: undefined, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ event_id: 'evt_test_1' }] })
      .mockResolvedValueOnce({ rowCount: undefined, rows: [] })
    const release = jest.fn<() => void>()
    connect.mockResolvedValue({ query, release })
    const rawBody = Buffer.from(JSON.stringify({
      event_id: 'evt_test_1',
      type: 'payment.captured',
      data: {
        session_id: 'ps_test_1', amount: 4200, currency_code: 'usd',
        card: { number: '4111111111111111', cvv: '123' },
        paymentMethod: { cardNumber: '5555555555554444', security_code: '999' },
        metadata: { cvv2: '321', cvc2: '654', cardholder_name: 'Synthetic Holder', expiration_month: '12', expiration_year: '2030',
          card_no: '4111111111111111', cvv_num: '987', 'ｃｖｖ': '654',
          cardData: { value: '5555555555554444', verificationValue: '123' } },
      },
    }))
    const timestamp = String(Math.floor(Date.now() / 1000))
    const res = response()

    await POST(request(rawBody, timestamp, validSignature(rawBody, timestamp)) as unknown as MedusaRequest,
      res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(202)
    expect(res.body).toEqual({ event_id: 'evt_test_1', status: 'accepted' })
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN', expect.stringContaining('INSERT INTO payment_webhook_inbox'), 'COMMIT',
    ])
    const storedPayload = JSON.parse(String(query.mock.calls[1]?.[1]?.[3]))
    expect(storedPayload.data).toEqual({
      session_id: 'ps_test_1', amount: 4200, currency_code: 'usd', metadata: {},
    })
    const serializedPayload = JSON.stringify(storedPayload)
    expect(serializedPayload).not.toMatch(/4111111111111111|5555555555554444|cvv|cvc|security_code|cardholder_name|expiration_month|expiration_year/)
    expect(serializedPayload).not.toMatch(/card_no|cvv_num|ｃｖｖ|cardData|verificationValue/i)
    expect(query.mock.calls[1]?.[1]?.[1]).toBe(createHmac('sha256', 'commerce-webhook-payload-v1').update(rawBody).digest('hex'))
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('rolls back and releases the mocked client when inbox insert fails', async () => {
    const dbError = new Error('synthetic inbox insert failure')
    const query = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rowCount: undefined, rows: [] })
      .mockRejectedValueOnce(dbError)
      .mockResolvedValueOnce({ rowCount: undefined, rows: [] })
    const release = jest.fn<() => void>()
    connect.mockReset().mockResolvedValue({ query, release })
    const rawBody = Buffer.from('{"event_id":"evt_test_insert_failure","type":"payment.captured"}')
    const timestamp = String(Math.floor(Date.now() / 1000))
    const res = response()

    await expect(POST(request(rawBody, timestamp, validSignature(rawBody, timestamp)) as unknown as MedusaRequest,
      res as unknown as MedusaResponse)).rejects.toBe(dbError)

    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN', expect.stringContaining('INSERT INTO payment_webhook_inbox'), 'ROLLBACK',
    ])
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('returns duplicate for the same payload and conflict for a changed payload with the same event id', async () => {
    const originalBody = Buffer.from('{"event_id":"evt_test_2","type":"payment.captured","amount":50}')
    const replayHash = createHmac('sha256', 'commerce-webhook-payload-v1').update(originalBody).digest('hex')
    const replayQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rowCount: undefined, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ payload_hash: replayHash }] })
      .mockResolvedValueOnce({ rowCount: undefined, rows: [] })
    const conflictQuery = jest.fn<FakeQuery>()
      .mockResolvedValueOnce({ rowCount: undefined, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ payload_hash: 'different-hash' }] })
      .mockResolvedValueOnce({ rowCount: undefined, rows: [] })
    const replayRelease = jest.fn<() => void>()
    const conflictRelease = jest.fn<() => void>()
    connect.mockReset()
      .mockResolvedValueOnce({ query: replayQuery, release: replayRelease })
      .mockResolvedValueOnce({ query: conflictQuery, release: conflictRelease })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const replayRes = response()
    await POST(request(originalBody, timestamp, validSignature(originalBody, timestamp)) as unknown as MedusaRequest,
      replayRes as unknown as MedusaResponse)

    const changedBody = Buffer.from('{"event_id":"evt_test_2","type":"payment.captured","amount":51}')
    const conflictRes = response()
    await POST(request(changedBody, timestamp, validSignature(changedBody, timestamp)) as unknown as MedusaRequest,
      conflictRes as unknown as MedusaResponse)

    expect(replayRes.statusCode).toBe(200)
    expect(replayRes.body).toEqual({ event_id: 'evt_test_2', status: 'duplicate' })
    expect(conflictRes.statusCode).toBe(409)
    expect(conflictRes.body).toEqual({ message: 'event_id was already used with a different payload' })
    expect(replayRelease).toHaveBeenCalledTimes(1)
    expect(conflictRelease).toHaveBeenCalledTimes(1)
  })
})
