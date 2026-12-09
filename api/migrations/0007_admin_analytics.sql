-- Independent administrator statistics; does not modify planning or reminders.
CREATE TABLE IF NOT EXISTS admin_analytics (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
