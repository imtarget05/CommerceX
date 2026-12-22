import type { PoolClient } from 'pg'

export const SIMULATOR_PROVIDER_ID = 'pp_payment-simulator_payment-simulator'
const runtimeIntl = Intl as typeof Intl & { supportedValuesOf: (key: 'currency') => string[] }
const RUNTIME_CURRENCY_CODES = new Set(runtimeIntl.supportedValuesOf('currency'))
const ADDITIONAL_FOUR_DECIMAL_CURRENCY_CODES = new Set(['CLF', 'UYW'])

export type RefundCandidate = {
  payment_id: string
  amount_minor: string
  currency_code: string
  captured_amount: string
  refunded_amount: string
  simulator_status: string
  simulator_amount: string
  simulator_refunded_amount: string
}

/** Resolve the only captured local-simulator payment attached to an order. */
export async function capturedSimulatorPayments(client: PoolClient, orderId: string): Promise<RefundCandidate[]> {
  const result = await client.query<RefundCandidate>(
    `SELECT p.id AS payment_id,p.amount AS amount_minor,p.currency_code,
            pc.captured_amount,pc.refunded_amount,s.status AS simulator_status,
            s.amount AS simulator_amount,s.refunded_amount AS simulator_refunded_amount
       FROM "order" o
       JOIN order_payment_collection opc ON opc.order_id=o.id
       JOIN payment_collection pc ON pc.id=opc.payment_collection_id AND pc.deleted_at IS NULL
       JOIN payment p ON p.payment_collection_id=pc.id AND p.deleted_at IS NULL
       JOIN payment_session ps ON ps.id=p.payment_session_id AND ps.deleted_at IS NULL
       JOIN commerce_payment_simulator s ON s.session_id=ps.id
      WHERE o.id=$1 AND o.deleted_at IS NULL AND p.captured_at IS NOT NULL
        AND p.provider_id=$2 AND ps.provider_id=$2
        AND s.status IN ('captured','partially_refunded')
      ORDER BY p.created_at DESC
      FOR UPDATE OF pc,p,ps,s`,
    [orderId, SIMULATOR_PROVIDER_ID],
  )
  return result.rows
}

function safeMinorUnits(value: unknown, scale: number): number | undefined {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) return undefined
  const decimalDigits = Math.log10(scale)
  const [whole, fraction = ''] = value.split('.')
  if (/[1-9]/.test(fraction.slice(decimalDigits))) return undefined
  const wholeMinor = BigInt(whole) * BigInt(scale)
  const fractionMinor = decimalDigits === 0
    ? 0n
    : BigInt(fraction.slice(0, decimalDigits).padEnd(decimalDigits, '0') || '0')
  const minor = wholeMinor + fractionMinor
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : undefined
}

export function remainingCapturedMinorUnits(candidate: RefundCandidate): number | undefined {
  const minorUnitScale = currencyMinorUnitScale(candidate.currency_code)
  if (minorUnitScale === undefined) return undefined
  const capturedMinor = safeMinorUnits(candidate.captured_amount, minorUnitScale)
  const refundedMinor = safeMinorUnits(candidate.refunded_amount, minorUnitScale)
  const simulatorAmountMinor = safeMinorUnits(candidate.simulator_amount, minorUnitScale)
  const simulatorRefundedMinor = safeMinorUnits(candidate.simulator_refunded_amount, minorUnitScale)
  if (capturedMinor === undefined || refundedMinor === undefined ||
      simulatorAmountMinor === undefined || simulatorRefundedMinor === undefined ||
      refundedMinor > capturedMinor || simulatorRefundedMinor > simulatorAmountMinor ||
      capturedMinor !== simulatorAmountMinor || refundedMinor !== simulatorRefundedMinor) return undefined
  return capturedMinor - refundedMinor
}

export function remainingCapturedAmount(candidate: RefundCandidate): number | undefined {
  const minorUnitScale = currencyMinorUnitScale(candidate.currency_code)
  const remainingMinor = remainingCapturedMinorUnits(candidate)
  return minorUnitScale === undefined || remainingMinor === undefined ? undefined : remainingMinor / minorUnitScale
}

/** Convert ISO currency minor units to Medusa's decimal currency amount. */
export function currencyMinorUnitScale(currencyCode: string): number | undefined {
  try {
    const normalizedCode = currencyCode.toUpperCase()
    if (!/^[A-Z]{3}$/.test(normalizedCode) ||
        (!RUNTIME_CURRENCY_CODES.has(normalizedCode) && !ADDITIONAL_FOUR_DECIMAL_CURRENCY_CODES.has(normalizedCode))) {
      return undefined
    }
    const digits = new Intl.NumberFormat('en', {
      style: 'currency', currency: normalizedCode,
    }).resolvedOptions().maximumFractionDigits
    return typeof digits === 'number' && Number.isInteger(digits) && digits >= 0 && digits <= 4
      ? 10 ** digits
      : undefined
  } catch {
    return undefined
  }
}

export function validIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200 &&
    [...value].every((char) => char >= '!' && char <= '~')
}

/** Parse a PostgreSQL numeric minor-unit value without allowing fractions or unsafe integers. */
export function positiveSafeMinorAmountFromStorage(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return undefined
  const amount = Number(value)
  return Number.isSafeInteger(amount) && amount > 0 ? amount : undefined
}

export function majorAmountDecimalFromMinorStorage(value: unknown, currencyCode: string): string | undefined {
  const minorAmount = positiveSafeMinorAmountFromStorage(value)
  const scale = currencyMinorUnitScale(currencyCode)
  if (minorAmount === undefined || scale === undefined) return undefined
  const scaleBig = BigInt(scale)
  const amountBig = BigInt(minorAmount)
  const whole = amountBig / scaleBig
  const fraction = amountBig % scaleBig
  const digits = Math.log10(scale)
  return digits === 0 ? whole.toString() : `${whole}.${fraction.toString().padStart(digits, '0')}`
}

export function minorAmountFromMajorStorage(value: unknown, currencyCode: string): number | undefined {
  const scale = currencyMinorUnitScale(currencyCode)
  return scale === undefined ? undefined : safeMinorUnits(value, scale)
}
