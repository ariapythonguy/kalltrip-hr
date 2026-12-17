function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function validMonth(value) {
  return typeof value === "string" && /^\d{4}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value + "-01T00:00:00Z"));
}

function dateString(date) {
  return date.toISOString().slice(0, 10);
}

function monthDates(month, today) {
  const [year, mon] = month.split("-").map(Number);
  const start = new Date(Date.UTC(year, mon - 1, 1));
  const end = new Date(Date.UTC(year, mon, 0));
  const last = dateString(end) > today ? today : dateString(end);
  const dates = [];
  for (let d = start; dateString(d) <= last; d.setUTCDate(d.getUTCDate() + 1)) {
    dates.push(dateString(d));
  }
  return dates;
}

function indiaToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return p.year + "-" + p.month + "-" + p.day;
}

function scheduledDate(date, exception) {
  if (exception === "public_holiday" || exception === "paid_leave" || exception === "lop") return false;
  if (exception === "working_day") return true;
  const day = new Date(date + "T00:00:00Z").getUTCDay();
  return day >= 1 && day <= 5;
}

async function getEmployeeStats(db, employee, month, today, detailed = false) {
  const dates = monthDates(month, today);
  const monthStart = month + "-01";
  const monthEnd = month + "-31";

  const [attendanceResult, exceptionResult, leaveResult, pendingResult, openingBalanceRow, availableBalanceRow, accrualCycle] = await Promise.all([
    db.prepare(`
      SELECT attendance_date, first_in, last_out, total_worked_minutes,
             total_worked_hours, entry_count, has_missing_punch,
             attendance_status, calculation_notes
      FROM daily_attendance
      WHERE employee_id = ? AND attendance_date >= ? AND attendance_date <= ?
      ORDER BY attendance_date
    `).bind(employee.id, monthStart, monthEnd).all(),
    db.prepare(`
      SELECT attendance_date, exception_type, title
      FROM work_calendar_exceptions
      WHERE attendance_date >= ? AND attendance_date <= ?
        AND (employee_id IS NULL OR employee_id = ?)
      ORDER BY CASE WHEN employee_id = ? THEN 1 ELSE 0 END
    `).bind(monthStart, monthEnd, employee.id, employee.id).all(),
    db.prepare(`
      SELECT id, start_date, end_date, leave_type, status, reason
      FROM leave_requests
      WHERE employee_id = ? AND status = 'approved'
        AND start_date <= ? AND end_date >= ?
      ORDER BY start_date
    `).bind(employee.id, monthEnd, monthStart).all(),
    db.prepare(`
      SELECT COUNT(*) AS count
      FROM leave_requests
      WHERE employee_id = ? AND status = 'pending'
        AND start_date <= ? AND end_date >= ?
    `).bind(employee.id, monthEnd, monthStart).first(),
    db.prepare("SELECT COALESCE(SUM(quantity_days),0) AS balance FROM leave_balance_ledger WHERE employee_id = ? AND transaction_date < ?").bind(employee.id, monthStart).first(),
    db.prepare("SELECT COALESCE(SUM(quantity_days),0) AS balance FROM leave_balance_ledger WHERE employee_id = ?").bind(employee.id).first(),
    db.prepare("SELECT accrual_days, qualifying_working_days, qualifying_hours, eligibility_status, calculation_notes FROM leave_accrual_cycles WHERE employee_id = ? AND cycle_month = ?").bind(employee.id, month).first()
  ]);

  const attendance = new Map((attendanceResult.results || []).map(x => [x.attendance_date, x]));
  const exceptions = new Map();
  for (const row of exceptionResult.results || []) exceptions.set(row.attendance_date, row.exception_type);
  const approved = leaveResult.results || [];
  const dayRows = [];
  let scheduledDays = 0, presentDays = 0, incompleteDays = 0, openDays = 0;
  let paidLeaveDays = 0, unpaidLeaveDays = 0, actualMinutes = 0, approvedPaidLeaveHours = 0;

  for (const date of dates) {
    const exception = exceptions.get(date) || null;
    const isScheduled = scheduledDate(date, exception);
    const att = attendance.get(date);
    const leave = approved.find(x => x.start_date <= date && x.end_date >= date);
    const paidLeave = Boolean(isScheduled && leave?.leave_type === "paid");
    const unpaidLeave = Boolean(isScheduled && leave?.leave_type === "unpaid");
    const minutes = Number(att?.total_worked_minutes || 0);
    const status = att?.attendance_status || null;

    if (isScheduled) scheduledDays++;
    if (paidLeave) { paidLeaveDays++; approvedPaidLeaveHours += 10; }
    if (unpaidLeave) unpaidLeaveDays++;
    actualMinutes += minutes;

    if (att && (att.has_missing_punch || status === "incomplete")) incompleteDays++;
    else if (att && (status === "pending" || status === "open")) openDays++;
    else if (att && minutes > 0) presentDays++;

    dayRows.push({
      date,
      scheduled: isScheduled,
      calendarException: exception,
      attendanceStatus: status,
      firstIn: att?.first_in || null,
      lastOut: att?.last_out || null,
      workedMinutes: minutes,
      workedHours: Math.round(minutes / 60 * 100) / 100,
      paidLeave,
      unpaidLeave,
      leaveRequestId: leave?.id || null,
      notes: att?.calculation_notes || null
    });
  }

  const totalActualHours = Math.round(actualMinutes / 60 * 100) / 100;
  const result = {
    employee: {
      id: employee.id,
      employeeCode: employee.employee_code,
      name: employee.full_name,
      department: employee.department,
      employmentType: employee.employment_type,
      dateOfJoining: employee.date_of_joining
    },
    month,
    scheduledDays,
    presentDays,
    incompleteDays,
    openDays,
    paidLeaveDays,
    unpaidLeaveDays,
    pendingLeaveRequests: Number(pendingResult?.count || 0),
    actualWorkedHours: totalActualHours,
    approvedPaidLeaveHours,
    openingLeaveBalance: 0,
    leaveAccrual: null,
    availableLeaveBalance: null,
    leaveBalanceStatus: "Not calculated yet — accrual eligibility and historical attendance are being validated."
  };

  if (detailed) result.days = dayRows;
  return result;
}

export async function getMyMonthlyStatistics(db, employeeId, month) {
  if (!validMonth(month)) return json({ error: "Supply month in YYYY-MM format." }, 400);
  const employee = await db.prepare(`
    SELECT id, employee_code, full_name, department, employment_type, date_of_joining
    FROM employees WHERE id = ? AND employment_status = 'active'
  `).bind(employeeId).first();
  if (!employee) return json({ error: "Employee record not found." }, 404);
  return json({ statistics: await getEmployeeStats(db, employee, month, indiaToday(), true) });
}

export async function getAdminMonthlyStatistics(db, month) {
  if (!validMonth(month)) return json({ error: "Supply month in YYYY-MM format." }, 400);
  const employees = await db.prepare(`
    SELECT id, employee_code, full_name, department, employment_type, date_of_joining
    FROM employees WHERE employment_status = 'active'
    ORDER BY full_name
  `).all();
  const today = indiaToday();
  const statistics = [];
  for (const employee of employees.results || []) {
    statistics.push(await getEmployeeStats(db, employee, month, today, false));
  }
  return json({ month, statistics });
}

export async function getAdminEmployeeStatistics(db, employeeId, month) {
  if (!validMonth(month)) return json({ error: "Supply month in YYYY-MM format." }, 400);
  const employee = await db.prepare(`
    SELECT id, employee_code, full_name, department, employment_type, date_of_joining
    FROM employees WHERE id = ? AND employment_status = 'active'
  `).bind(employeeId).first();
  if (!employee) return json({ error: "Employee record not found." }, 404);
  return json({ statistics: await getEmployeeStats(db, employee, month, indiaToday(), true) });
}
