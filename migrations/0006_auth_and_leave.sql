
-- Migration 0006: Employee OTP authentication and leave requests
-- Safe additive migration. Existing employee and attendance records remain unchanged.

-- 1. OTP challenges
CREATE TABLE employee_auth_otps (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    email TEXT NOT NULL,
    otp_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    consumed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (employee_id) REFERENCES employees(id)
);

CREATE INDEX idx_auth_otps_employee_created
ON employee_auth_otps(employee_id, created_at);

CREATE INDEX idx_auth_otps_expiry
ON employee_auth_otps(expires_at);


-- 2. Employee login sessions
-- Store only a hash of the random session token.
CREATE TABLE employee_sessions (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    session_token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (employee_id) REFERENCES employees(id)
);

CREATE INDEX idx_employee_sessions_employee
ON employee_sessions(employee_id);

CREATE INDEX idx_employee_sessions_expiry
ON employee_sessions(expires_at);


-- 3. Employee leave requests
CREATE TABLE leave_requests (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    leave_type TEXT NOT NULL DEFAULT 'paid',
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    reviewed_by TEXT,
    reviewed_at TEXT,
    admin_notes TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (employee_id) REFERENCES employees(id),
    FOREIGN KEY (reviewed_by) REFERENCES employees(id),

    CHECK (end_date >= start_date)
);

CREATE INDEX idx_leave_requests_employee
ON leave_requests(employee_id, start_date);

CREATE INDEX idx_leave_requests_status
ON leave_requests(status, start_date);

CREATE INDEX idx_leave_requests_dates
ON leave_requests(start_date, end_date);


-- 4. Employee email lookup
CREATE INDEX idx_employees_email
ON employees(email);
