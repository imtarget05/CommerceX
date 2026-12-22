import { describe, expect, it, vi } from "vitest"
import { IdempotentReservationAdapter } from "../src/workflows/reserve-with-idempotency"

describe("IdempotentReservationAdapter", () => {
  it("shares one in-flight reservation result for concurrent retries", async () => {
    let complete!: (value: { reservation_ids: string[] }) => void
    const reserve = vi.fn(() => new Promise<{ reservation_ids: string[] }>((resolve) => {
      complete = resolve
    }))
    const adapter = new IdempotentReservationAdapter(reserve)
    const request = [{ inventory_item_id: "seat-A1", location_id: "depot-1", quantity: 1 }]

    const first = adapter.run("tenant-1", "request-9", request)
    const retry = adapter.run("tenant-1", "request-9", request)
    expect(reserve).toHaveBeenCalledTimes(1)
    complete({ reservation_ids: ["res-1"] })
    await expect(first).resolves.toEqual({ reservation_ids: ["res-1"] })
    await expect(retry).resolves.toEqual({ reservation_ids: ["res-1"] })
  })

  it("does not share keys across tenant scopes", async () => {
    const reserve = vi.fn(async () => ({ reservation_ids: ["res"] }))
    const adapter = new IdempotentReservationAdapter(reserve)
    const request = [{ inventory_item_id: "seat-A1", location_id: "depot-1", quantity: 1 }]
    await adapter.run("tenant-1", "same-key", request)
    await adapter.run("tenant-2", "same-key", request)
    expect(reserve).toHaveBeenCalledTimes(2)
  })

  it("rejects blank idempotency inputs without reserving", async () => {
    const reserve = vi.fn(async () => ({ reservation_ids: [] }))
    const adapter = new IdempotentReservationAdapter(reserve)
    await expect(adapter.run("tenant-1", " ", [])).rejects.toThrow("required")
    expect(reserve).not.toHaveBeenCalled()
  })
})
