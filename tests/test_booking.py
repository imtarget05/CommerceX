import sys
import threading
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parents[1] / "src"))
from booking.service import BookingError, BookingService, Trip

class BookingTests(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.service = BookingService([Trip("t1", "HCMC", "Da Lat", 1, 250000)], self.events.append)

    def test_search_and_idempotent_retry_emit_once(self):
        self.assertEqual(["t1"], [t.id for t in self.service.search("hcmc", "da lat")])
        first = self.service.reserve("t1", "1", "request-1")
        second = self.service.reserve("t1", "1", "request-1")
        self.assertEqual(first, second)
        self.assertEqual(1, len(self.events))

    def test_competing_requests_cannot_take_same_seat(self):
        outcomes = []
        barrier = threading.Barrier(3)
        def reserve(key):
            barrier.wait()
            try:
                outcomes.append(self.service.reserve("t1", "1", key).id)
            except BookingError:
                outcomes.append("unavailable")
        threads = [threading.Thread(target=reserve, args=(k,)) for k in ("a", "b")]
        for t in threads: t.start()
        barrier.wait()
        for t in threads: t.join()
        self.assertEqual(1, sum(o != "unavailable" for o in outcomes))
        self.assertEqual(1, len(self.events))

if __name__ == "__main__": unittest.main()
