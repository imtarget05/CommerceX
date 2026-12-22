/**
 * Medusa extension helper: collapse retries with the same request key before
 * invoking the upstream reservation workflow. The durable store must enforce
 * a unique constraint on (scope, key); this in-memory implementation is only
 * a contract/test adapter and is not suitable for multi-process production.
 */
export type ReservationInput = {
  inventory_item_id: string
  location_id: string
  quantity: number
}

export type ReservationResult = { reservation_ids: string[] }
export type Reserve = (
  reservations: ReservationInput[],
) => Promise<ReservationResult>

export class IdempotentReservationAdapter {
  private readonly requests = new Map<string, Promise<ReservationResult>>()

  constructor(private readonly reserve: Reserve) {}

  run(
    scope: string,
    key: string,
    reservations: ReservationInput[],
  ): Promise<ReservationResult> {
    if (!scope.trim() || !key.trim()) {
      return Promise.reject(new Error("scope and idempotency key are required"))
    }
    const requestKey = `${scope}:${key}`
    const existing = this.requests.get(requestKey)
    if (existing) return existing

    const pending = this.reserve(reservations)
    this.requests.set(requestKey, pending)
    pending.catch(() => {
      if (this.requests.get(requestKey) === pending) {
        this.requests.delete(requestKey)
      }
    })
    return pending
  }
}
