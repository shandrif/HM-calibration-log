-- The stores' own wastage report, one row per day, uploaded by head office (worker/wasteReport.ts).
-- lines = JSON array of ReportLine (shared/wasteReport.ts). Uploading a day again replaces it.
CREATE TABLE waste_reports (
  day TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  lines TEXT NOT NULL
) WITHOUT ROWID;
