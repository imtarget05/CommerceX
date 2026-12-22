"""Small deterministic booking domain slice for local integration work."""
from dataclasses import dataclass
from threading import RLock
from typing import Callable


@dataclass(frozen=True)
class Trip:
    id: str
    origin: str
    destination: str
    seats: int
    price_cents: int


@dataclass(frozen=True)
class Booking:
    id: str
    trip_id: str
    seat: str
    idempotency_key: str
    status: str


class BookingError(Exception):
    """Expected domain error."""


class BookingService:
    def __init__(self, trips: list[Trip], emit: Callable[[dict], None] | None = None):
        self.trips = {trip.id: trip for trip in trips}
        self._bookings: dict[str, Booking] = {}
        self._keys: dict[str, str] = {}
        self._lock = RLock()
        self._emit = emit or (lambda event: None)

    def search(self, origin: str, destination: str) -> list[Trip]:
        return sorted((t for t in self.trips.values()
                       if t.origin.casefold() == origin.casefold()
                       and t.destination.casefold() == destination.casefold()),
                      key=lambda t: t.id)

    def reserve(self, trip_id: str, seat: str, key: str) -> Booking:
        if not key.strip():
            raise BookingError("idempotency key is required")
        with self._lock:
            if key in self._keys:
                return self._bookings[self._keys[key]]
            trip = self.trips.get(trip_id)
            if trip is None:
                raise BookingError("trip not found")
            if not 1 <= int(seat) <= trip.seats:
                raise BookingError("seat is unavailable")
            if any(b.trip_id == trip_id and b.seat == seat and b.status == "HELD"
                   for b in self._bookings.values()):
                raise BookingError("seat is unavailable")
            booking = Booking(f"bk_{len(self._bookings) + 1}", trip_id, seat, key, "HELD")
            self._bookings[booking.id] = booking
            self._keys[key] = booking.id
            self._emit({"event_id": booking.id, "event_type": "booking.held.v1",
                        "booking_id": booking.id, "trip_id": trip_id,
                        "seat": seat, "amount_cents": trip.price_cents})
            return booking
