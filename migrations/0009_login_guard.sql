-- Sign-in guard: wrong PINs / admin passwords counted per key in one database step, so parallel
-- guesses all count. Keys: "pin:<store>:<ip>", "pin:<store>", "adm:<ip>", "adm:*".
-- Also holds the daily bag-scan count per store ("scan:<store>:<day>"). Rows older than two days
-- are removed by the nightly job.
CREATE TABLE IF NOT EXISTS login_guard (
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
