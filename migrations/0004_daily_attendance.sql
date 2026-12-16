
-- Migration 0004: Daily attendance calculations
-- Stores calculated summaries separately from raw Jibble entries.

CREATE TABLE daily_attendance (
    id TEXT PRIMARY KEY,

    employee_id TEXT NOT NULL,
    attendance_date TEXT NOT NULL,

    first_in TEXT,
    last_out TEXT,

    total_worked_minutes INTEGER NOT NULL DEFAULT 0,
    total_worked_hours REAL NOT NULL DEFAULT 0,

    entry_count INTEGER NOT NULL DEFAULT 0,
    has_missing_punch INTEGER NOT NULL DEFAULT 0
        CHECK (has_missing_punch IN (0, 1)),

    late_minutes INTEGER NOT NULL DEFAULT 0,

    attendance_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            attendance_status IN (
                'pending',
                'present',
                'incomplete',
                'absent',
                'holiday',
                'paid_leave',
                'lop'
            )
        ),

    calculation_notes TEXT,
    source_entry_count INTEGER NOT NULL DEFAULT 0,

    calculated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (employee_id) REFERENCES employees(id),

    UNIQUE (employee_id, attendance_date)
);

CREATE INDEX idx_daily_attendance_date
ON daily_attendance(attendance_date);

CREATE INDEX idx_daily_attendance_employee_date
ON daily_attendance(employee_id, attendance_date);
