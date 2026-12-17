-- Migration 0007: Leave entitlement and auditable balance ledger
-- Additive only. Existing employee, attendance and leave-request data is preserved.

CREATE TABLE leave_policy_config (
  config_key TEXT PRIMARY KEY,
  config_value TEXT NOT NULL,
  description TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO leave_policy_config (config_key, config_value, description) VALUES
  ('policy_effective_date', '2026-12-01', 'Effective date for the current leave policy'),
  ('monthly_working_days_required', '22', 'Qualifying scheduled working days per accrual cycle'),
  ('monthly_hours_required', '220', 'Qualifying verified/credited hours per accrual cycle'),
  ('hours_per_leave_day', '10', 'Hours credited or deducted for one full leave day'),
  ('probation_unlock_working_days', '132', 'Working days required before probation leave unlocks, plus confirmation'),
  ('intern_unlock_working_days', '66', 'Working days required before intern leave unlocks'),
  ('confirmed_carry_forward_cap', '6', 'Maximum confirmed-staff leave days carried into next calendar year');

CREATE TABLE leave_balance_ledger (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  transaction_date TEXT NOT NULL,
  leave_year INTEGER NOT NULL,
  transaction_type TEXT NOT NULL CHECK (
    transaction_type IN ('opening', 'accrual', 'leave_used', 'admin_adjustment', 'carry_forward', 'expiry', 'reversal')
  ),
  quantity_days REAL NOT NULL,
  source_type TEXT,
  source_id TEXT,
  description TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (employee_id) REFERENCES employees(id),
  FOREIGN KEY (created_by) REFERENCES employees(id)
);

CREATE UNIQUE INDEX idx_leave_ledger_source_unique
ON leave_balance_ledger(employee_id, transaction_type, source_type, source_id)
WHERE source_id IS NOT NULL;

CREATE INDEX idx_leave_ledger_employee_date
ON leave_balance_ledger(employee_id, transaction_date, id);

CREATE INDEX idx_leave_ledger_year
ON leave_balance_ledger(employee_id, leave_year);

CREATE TABLE leave_accrual_cycles (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  cycle_month TEXT NOT NULL,
  qualifying_working_days INTEGER NOT NULL DEFAULT 0,
  qualifying_hours REAL NOT NULL DEFAULT 0,
  attendance_qualified INTEGER NOT NULL DEFAULT 0 CHECK (attendance_qualified IN (0,1)),
  hours_qualified INTEGER NOT NULL DEFAULT 0 CHECK (hours_qualified IN (0,1)),
  accrual_days REAL NOT NULL DEFAULT 0,
  eligibility_status TEXT NOT NULL DEFAULT 'locked'
    CHECK (eligibility_status IN ('eligible', 'locked', 'not_qualified')),
  calculation_notes TEXT,
  calculated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(employee_id, cycle_month),
  FOREIGN KEY (employee_id) REFERENCES employees(id)
);

CREATE INDEX idx_leave_accrual_cycles_employee
ON leave_accrual_cycles(employee_id, cycle_month);
