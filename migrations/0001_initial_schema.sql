-- Initial foundation only. No imported Jibble attendance is written in Checkpoint A.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  employee_code TEXT UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE,
  department TEXT,
  employment_type TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (employment_type IN ('confirmed', 'probation', 'intern')),
  employment_status TEXT NOT NULL DEFAULT 'active'
    CHECK (employment_status IN ('active', 'inactive')),
  date_of_joining TEXT,
  confirmation_date TEXT,
  jibble_person_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS policy_versions (
  id TEXT PRIMARY KEY,
  effective_from TEXT NOT NULL,
  policy_json TEXT NOT NULL,
  change_note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS attendance_imports (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'jibble',
  started_at TEXT NOT NULL,
  completed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed')),
  records_received INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT
);

CREATE TABLE IF NOT EXISTS jibble_time_entries (
  jibble_entry_id TEXT PRIMARY KEY,
  jibble_person_id TEXT NOT NULL,
  entry_type TEXT,
  entry_time_utc TEXT,
  local_time TEXT,
  belongs_to_date TEXT,
  raw_json TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_jibble_entries_person_date
  ON jibble_time_entries (jibble_person_id, belongs_to_date);

INSERT OR IGNORE INTO schema_migrations(version) VALUES ('0001_initial_schema');
