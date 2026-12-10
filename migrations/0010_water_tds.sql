-- Daily water TDS reading (ppm) taken by the store. Re-tests are new rows; the latest of the day counts.
CREATE TABLE water_tds (
  id TEXT PRIMARY KEY,
  store_id INTEGER NOT NULL,
  day TEXT NOT NULL,       -- store day (same 04:00 cut as the shifts)
  ppm INTEGER NOT NULL,
  by TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX water_tds_store_day ON water_tds (store_id, day);
CREATE INDEX water_tds_day ON water_tds (day);
