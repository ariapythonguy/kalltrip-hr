
-- Migration 0003: Attendance sync recovery

ALTER TABLE attendance_imports
ADD COLUMN start_date TEXT;

ALTER TABLE attendance_imports
ADD COLUMN end_date TEXT;

ALTER TABLE attendance_imports
ADD COLUMN active_people_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE attendance_imports
ADD COLUMN records_fetched INTEGER NOT NULL DEFAULT 0;

CREATE TABLE attendance_sync_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_successful_date TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO attendance_sync_state (
    id,
    last_successful_date
)
VALUES (
    1,
    '2026-12-15'
);
