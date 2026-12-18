-- Company-wide comp-off holidays for December 2026.
-- The global date uniqueness index makes this safe to apply once.
INSERT OR IGNORE INTO work_calendar_exceptions
  (id, attendance_date, employee_id, exception_type, title, hours_credit, notes)
VALUES
  ('company-comp-off-2026-12-25', '2026-12-25', NULL, 'public_holiday',
   'Christmas Comp Off', 10, 'Company-wide comp-off; 10-hour credit allocation per active employee.'),
  ('company-comp-off-2026-12-31', '2026-12-31', NULL, 'public_holiday',
   'New Year Eve Comp Off', 10, 'Company-wide comp-off; 10-hour credit allocation per active employee.');
