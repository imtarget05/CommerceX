import { describe, expect, it, jest } from '@jest/globals'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'

const connect = jest.fn()
const Pool = jest.fn(() => ({ connect, query: jest.fn() }))
jest.doMock('pg', () => ({ Pool }))
jest.doMock('@medusajs/core-flows', () => ({ createReservationsWorkflow: jest.fn() }))
const { POST } = require('../route') as typeof import('../route')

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

function request(body: unknown) {
  return { body, get: (name: string) => name === 'Idempotency-Key' ? 'synthetic-reservation-key' : undefined }
}

describe('reservation request boundary', () => {
  it.each([undefined, null, [], 'invalid'])('rejects a non-object body (%s) before connecting to PostgreSQL', async (body) => {
    const res = response()

    await POST(request(body) as unknown as MedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ message: 'A JSON object body is required' })
    expect(connect).not.toHaveBeenCalled()
  })

  it.each([null, [], 7, 'invalid'])('rejects a non-object reservation item (%s) before connecting to PostgreSQL', async (item) => {
    const res = response()

    await POST(request({ reservations: [item] }) as unknown as MedusaRequest, res as unknown as MedusaResponse)

    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ message: 'Each reservation requires inventory_item_id, location_id and a positive integer quantity' })
    expect(connect).not.toHaveBeenCalled()
  })
})
