
CREATE TABLE work_calendar_exceptions (
    id TEXT PRIMARY KEY,
    attendance_date TEXT NOT NULL,

    employee_id TEXT,

    exception_type TEXT NOT NULL CHECK (
        exception_type IN (
            'public_holiday',
            'paid_leave',
            'lop',
            'working_day'
        )
    ),

    title TEXT NOT NULL,
    hours_credit REAL NOT NULL DEFAULT 10,

    notes TEXT,

    approved_by TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (employee_id) REFERENCES employees(id)
);

CREATE INDEX idx_calendar_exceptions_date
ON work_calendar_exceptions(attendance_date);

CREATE INDEX idx_calendar_exceptions_employee_date
ON work_calendar_exceptions(employee_id, attendance_date);

CREATE UNIQUE INDEX idx_calendar_global_unique
ON work_calendar_exceptions(attendance_date)
WHERE employee_id IS NULL;

CREATE UNIQUE INDEX idx_calendar_employee_unique
ON work_calendar_exceptions(attendance_date, employee_id)
WHERE employee_id IS NOT NULL;
