function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function daysBetween(start, end) {
  return (Date.parse(end + "T00:00:00Z") - Date.parse(start + "T00:00:00Z")) / 86400000;
}

async function getBalance(db, employeeId) {
  const row = await db.prepare(`
    SELECT COALESCE(SUM(quantity_days), 0) AS balance
    FROM leave_balance_ledger
    WHERE employee_id = ?
  `).bind(employeeId).first();
  return Math.max(0, Number(row?.balance || 0));
}

async function countRequestedWorkingDays(db, employeeId, startDate, endDate) {
  const exceptions = await db.prepare(`
    SELECT attendance_date, exception_type
    FROM work_calendar_exceptions
    WHERE attendance_date >= ? AND attendance_date <= ?
      AND (employee_id IS NULL OR employee_id = ?)
    ORDER BY CASE WHEN employee_id = ? THEN 1 ELSE 0 END
  `).bind(startDate, endDate, employeeId, employeeId).all();
  const map = new Map();
  for (const row of exceptions.results || []) map.set(row.attendance_date, row.exception_type);

  let count = 0;
  for (let offset = 0; offset <= daysBetween(startDate, endDate); offset++) {
    const d = new Date(startDate + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + offset);
    const date = d.toISOString().slice(0, 10);
    const exception = map.get(date);
    if (exception === "working_day") { count++; continue; }
    if (["public_holiday", "paid_leave", "lop"].includes(exception)) continue;
    const weekday = d.getUTCDay();
    if (weekday >= 1 && weekday <= 5) count++;
  }
  return count;
}

export async function calculateLeavePreview(db, employeeId, startDate, endDate) {
  if (!validDate(startDate) || !validDate(endDate) || endDate < startDate ||
      daysBetween(startDate, endDate) > 30) {
    return { error: "Select a valid leave date range.", status: 400 };
  }
  const [balance, employee] = await Promise.all([
    getBalance(db, employeeId),
    db.prepare("SELECT system_role FROM employees WHERE id = ?").bind(employeeId).first()
  ]);
  const requestedDays = await countRequestedWorkingDays(db, employeeId, startDate, endDate);
  const isAdmin = employee?.system_role === "admin";
  const leaveType = balance >= requestedDays && requestedDays > 0 ? "paid" : "unpaid";
  return {
    balanceDays: balance,
    requestedWorkingDays: requestedDays,
    leaveType,
    isAdmin,
    lwpDays: leaveType === "unpaid" ? requestedDays : 0,
    warning: leaveType === "unpaid"
      ? (balance <= 0
          ? "LWP – Leave Without Pay: you have no accrued paid leave balance."
          : "LWP – Leave Without Pay: your requested working days exceed your available paid leave balance.")
      : "Your available paid leave balance covers this request."
  };
}

export async function getMyLeavePreview(db, employeeId, startDate, endDate) {
  const result = await calculateLeavePreview(db, employeeId, startDate, endDate);
  if (result.error) return json({ error: result.error }, result.status);
  return json(result);
}
