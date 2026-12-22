import { describe, expect, it } from '@jest/globals'
import {
  validAdjustmentAmount,
  validAdjustmentType,
  validIdempotencyKey,
  validLineItemId,
  validReason,
  validRequesterId,
} from '../shared'

describe('order adjustment validation contracts', () => {
  it('accepts only price or line_item adjustment types', () => {
    expect(validAdjustmentType('price')).toBe(true)
    expect(validAdjustmentType('line_item')).toBe(true)
    expect(validAdjustmentType('percentage')).toBe(false)
    expect(validAdjustmentType('')).toBe(false)
    expect(validAdjustmentType(undefined)).toBe(false)
  })

  it('accepts only positive safe integer adjustment amounts', () => {
    expect(validAdjustmentAmount(500)).toBe(true)
    expect(validAdjustmentAmount(1)).toBe(true)
    expect(validAdjustmentAmount(0)).toBe(false)
    expect(validAdjustmentAmount(-10)).toBe(false)
    expect(validAdjustmentAmount(1.5)).toBe(false)
    expect(validAdjustmentAmount('500')).toBe(false)
    expect(validAdjustmentAmount(undefined)).toBe(false)
  })

  it('accepts reasons between 3 and 500 characters', () => {
    expect(validReason('Damaged item')).toBe(true)
    expect(validReason('   ')).toBe(false)
    expect(validReason('ab')).toBe(false)
    expect(validReason('x'.repeat(501))).toBe(false)
    expect(validReason(undefined)).toBe(false)
  })

  it('accepts bounded requester ids', () => {
    expect(validRequesterId('actor_abc')).toBe(true)
    expect(validRequesterId('')).toBe(false)
    expect(validRequesterId('has space')).toBe(false)
    expect(validRequesterId('x'.repeat(121))).toBe(false)
  })

  it('accepts bounded line item ids', () => {
    expect(validLineItemId('item_abc')).toBe(true)
    expect(validLineItemId('')).toBe(false)
    expect(validLineItemId('has space')).toBe(false)
    expect(validLineItemId('x'.repeat(121))).toBe(false)
  })

  it('accepts only bounded visible ASCII idempotency keys', () => {
    expect(validIdempotencyKey('adjust-key-1')).toBe(true)
    expect(validIdempotencyKey('')).toBe(false)
    expect(validIdempotencyKey('has space')).toBe(false)
    expect(validIdempotencyKey('x'.repeat(201))).toBe(false)
  })
})
