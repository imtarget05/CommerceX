export type AdjustmentType = 'price' | 'line_item'

export function validAdjustmentType(value: unknown): value is AdjustmentType {
  return value === 'price' || value === 'line_item'
}

export function validAdjustmentAmount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

export function validReason(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length >= 3 && value.length <= 500
}

export function validRequesterId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value)
}

export function validLineItemId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value)
}

export function validIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200 &&
    [...value].every((char) => char >= '!' && char <= '~')
}
