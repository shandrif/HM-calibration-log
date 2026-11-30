-- Items a store does not serve (shown as N/A): JSON array of slots, e.g. ["hot_drip:ethiopian"].
ALTER TABLE stores ADD COLUMN na TEXT NOT NULL DEFAULT '[]';
-- Production and expiry date of each bean bag (YYYY-MM-DD).
ALTER TABLE bean_changes ADD COLUMN prod TEXT NOT NULL DEFAULT '';
ALTER TABLE bean_changes ADD COLUMN exp TEXT NOT NULL DEFAULT '';
