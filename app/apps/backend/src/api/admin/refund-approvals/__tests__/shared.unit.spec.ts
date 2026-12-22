import { describe, expect, it } from '@jest/globals'
import {
  currencyMinorUnitScale, majorAmountDecimalFromMinorStorage, minorAmountFromMajorStorage,
  positiveSafeMinorAmountFromStorage, remainingCapturedAmount, remainingCapturedMinorUnits, validIdempotencyKey,
} from '../shared'

describe('refund approval money and replay contracts', () => {
  it('converts ISO minor units for zero-, two-, three-, and four-decimal currencies', () => {
    expect(currencyMinorUnitScale('VND')).toBe(1)
    expect(currencyMinorUnitScale('vnd')).toBe(1)
    expect(currencyMinorUnitScale('USD')).toBe(100)
    expect(currencyMinorUnitScale('KWD')).toBe(1000)
    expect(currencyMinorUnitScale('CLF')).toBe(10000)
    expect(currencyMinorUnitScale('UYW')).toBe(10000)
    expect(currencyMinorUnitScale('not-a-currency')).toBeUndefined()
  })

  it('rejects unknown and non-payment currency codes accepted syntactically by Intl', () => {
    expect(currencyMinorUnitScale('ZZZ')).toBeUndefined()
    expect(currencyMinorUnitScale('XXX')).toBeUndefined()
    expect(currencyMinorUnitScale('XTS')).toBeUndefined()
  })

  it('fails closed unless Medusa captured/refunded amounts match the local simulator ledger', () => {
    const payment = {
      payment_id: 'pay_test', amount_minor: '4500000', currency_code: 'vnd',
      captured_amount: '4500000', refunded_amount: '500000',
      simulator_status: 'partially_refunded', simulator_amount: '4500000', simulator_refunded_amount: '500000',
    }
    expect(remainingCapturedAmount(payment)).toBe(4000000)
    expect(remainingCapturedAmount({ ...payment, simulator_refunded_amount: '0' })).toBeUndefined()
    expect(remainingCapturedAmount({ ...payment, simulator_amount: '4500001' })).toBeUndefined()
    expect(remainingCapturedAmount({ ...payment, captured_amount: '-1', simulator_amount: '-1' })).toBeUndefined()
    expect(remainingCapturedAmount({ ...payment, refunded_amount: '-1', simulator_refunded_amount: '-1' })).toBeUndefined()
    expect(remainingCapturedAmount({ ...payment, captured_amount: '4500000.000000', simulator_amount: '4500000.000000' })).toBe(4000000)
    expect(remainingCapturedAmount({ ...payment, captured_amount: '100', simulator_amount: '100',
      refunded_amount: '101', simulator_refunded_amount: '101' })).toBeUndefined()
    expect(remainingCapturedAmount({ ...payment, captured_amount: '100', simulator_amount: '100',
      refunded_amount: '100.0000005', simulator_refunded_amount: '100.0000005' })).toBeUndefined()
  })

  it('compares captured amounts exactly at currency precision', () => {
    const usd = {
      payment_id: 'pay_usd_test', amount_minor: '1025', currency_code: 'USD',
      captured_amount: '10.25', refunded_amount: '0.25',
      simulator_status: 'partially_refunded', simulator_amount: '10.25', simulator_refunded_amount: '0.25',
    }
    expect(remainingCapturedAmount(usd)).toBe(10)
    expect(remainingCapturedAmount({ ...usd, captured_amount: '1.001', simulator_amount: '1.001' })).toBeUndefined()
    expect(remainingCapturedAmount({ ...usd, captured_amount: '9007199254740992', simulator_amount: '9007199254740993',
      refunded_amount: '0', simulator_refunded_amount: '0' })).toBeUndefined()
    expect(remainingCapturedMinorUnits(usd)).toBe(1000)
  })

  it('converts stored refund units without floating-point rounding', () => {
    expect(majorAmountDecimalFromMinorStorage('1025', 'USD')).toBe('10.25')
    expect(majorAmountDecimalFromMinorStorage('1', 'KWD')).toBe('0.001')
    expect(majorAmountDecimalFromMinorStorage('1025', 'ZZZ')).toBeUndefined()
    expect(minorAmountFromMajorStorage('10.250000', 'USD')).toBe(1025)
    expect(minorAmountFromMajorStorage('10.251', 'USD')).toBeUndefined()
    expect(minorAmountFromMajorStorage('90071992547409.92', 'USD')).toBeUndefined()
  })

  it('accepts only bounded visible ASCII idempotency keys', () => {
    expect(validIdempotencyKey('refund-key-1')).toBe(true)
    expect(validIdempotencyKey('!~')).toBe(true)
    expect(validIdempotencyKey('x'.repeat(200))).toBe(true)
    expect(validIdempotencyKey('')).toBe(false)
    expect(validIdempotencyKey('has space')).toBe(false)
    expect(validIdempotencyKey('x'.repeat(201))).toBe(false)
    expect(validIdempotencyKey('line\nbreak')).toBe(false)
    expect(validIdempotencyKey('é')).toBe(false)
    expect(validIdempotencyKey(42)).toBe(false)
  })

  it('accepts only positive safe integer minor amounts read from storage', () => {
    expect(positiveSafeMinorAmountFromStorage('4500000')).toBe(4500000)
    expect(positiveSafeMinorAmountFromStorage(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER)
    expect(positiveSafeMinorAmountFromStorage('0')).toBeUndefined()
    expect(positiveSafeMinorAmountFromStorage('-1')).toBeUndefined()
    expect(positiveSafeMinorAmountFromStorage('1.5')).toBeUndefined()
    expect(positiveSafeMinorAmountFromStorage('1e3')).toBeUndefined()
    expect(positiveSafeMinorAmountFromStorage('NaN')).toBeUndefined()
    expect(positiveSafeMinorAmountFromStorage('9007199254740992')).toBeUndefined()
    expect(positiveSafeMinorAmountFromStorage(100)).toBeUndefined()
  })
})
