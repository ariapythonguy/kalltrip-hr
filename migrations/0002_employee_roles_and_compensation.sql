
-- Migration 0002: Employee roles and compensation

ALTER TABLE employees
ADD COLUMN system_role TEXT NOT NULL DEFAULT 'employee'
CHECK (system_role IN ('admin', 'employee'));

CREATE TABLE employee_compensation (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    monthly_salary_paise INTEGER NOT NULL,
    salary_basis TEXT NOT NULL
        CHECK (salary_basis IN ('fixed_monthly', 'attendance_prorated')),
    currency TEXT NOT NULL DEFAULT 'INR',
    effective_from TEXT NOT NULL,
    effective_to TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (employee_id) REFERENCES employees(id),
    UNIQUE (employee_id, effective_from)
);

CREATE INDEX idx_employee_compensation_employee
ON employee_compensation(employee_id);
