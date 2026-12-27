CREATE TABLE IF NOT EXISTS demo_routes (
  route_id INTEGER PRIMARY KEY,
  destination TEXT NOT NULL,
  unit_price_vnd INTEGER NOT NULL CHECK (unit_price_vnd > 0)
);
INSERT OR IGNORE INTO demo_routes(route_id,destination,unit_price_vnd) VALUES
  (0,'Đà Lạt',450000),(1,'Nha Trang',380000),
  (2,'Vũng Tàu',200000),(3,'Cần Thơ',240000);
CREATE TABLE IF NOT EXISTS demo_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  idempotency_key TEXT,
  fingerprint TEXT,
  client INTEGER NOT NULL CHECK (client BETWEEN 0 AND 7),
  route INTEGER NOT NULL REFERENCES demo_routes(route_id),
  qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 5),
  unit_price_vnd INTEGER NOT NULL CHECK (unit_price_vnd > 0),
  status TEXT NOT NULL CHECK (status IN ('paid','pending','refunded')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(session_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS demo_orders_session ON demo_orders(session_id,id DESC);
INSERT OR IGNORE INTO demo_orders(id,session_id,client,route,qty,unit_price_vnd,status,created_at) VALUES
  (4821,'fixture',7,3,4,240000,'paid','2026-11-30 09:18:00'),
  (4822,'fixture',6,1,2,380000,'paid','2026-11-30 10:37:00'),
  (4823,'fixture',5,0,1,450000,'paid','2026-11-30 11:41:00'),
  (4824,'fixture',4,2,2,200000,'paid','2026-11-30 12:03:00'),
  (4825,'fixture',3,3,1,240000,'refunded','2026-11-30 13:22:00'),
  (4826,'fixture',2,1,1,380000,'paid','2026-11-30 13:56:00'),
  (4827,'fixture',1,2,3,200000,'pending','2026-11-30 14:18:00'),
  (4828,'fixture',0,0,2,450000,'paid','2026-11-30 14:32:00');
