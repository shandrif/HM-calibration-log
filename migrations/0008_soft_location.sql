-- Location is collected but never required: remember what the last sign-in shared.
ALTER TABLE stores ADD COLUMN login_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stores ADD COLUMN login_loc TEXT NOT NULL DEFAULT '';   -- 'in' | 'out' | 'none' (not shared) | 'nostore' (store has no location set)
ALTER TABLE stores ADD COLUMN login_dist INTEGER;                   -- metres from the store when shared
