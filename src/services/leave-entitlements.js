function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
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
  const row = await db.prepare(`SELECT COALESCE(SUM(quantity_days), 0) AS balance FROM leave_balance_ledger WHERE employee_id = ?`).bind(employeeId).first();
  return Math.max(0, Number(row?.balance || 0));
}
export async function countRequestedWorkingDays(db, employeeId, startDate, endDate) {
  const exceptions = await db.prepare(`
    SELECT attendance_date, exception_type FROM work_calendar_exceptions
    WHERE attendance_date >= ? AND attendance_date <= ? AND (employee_id IS NULL OR employee_id = ?)
    ORDER BY CASE WHEN employee_id = ? THEN 1 ELSE 0 END
  `).bind(startDate, endDate, employeeId, employeeId).all();
  const map = new Map();
  for (const row of exceptions.results || []) map.set(row.attendance_date, row.exception_type);
  let count = 0;
  for (let offset = 0; offset <= daysBetween(startDate, endDate); offset++) {
    const d = new Date(startDate + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + offset);
    const date = d.toISOString().slice(0, 10), exception = map.get(date);
    if (exception === "working_day") { count++; continue; }
    if (["public_holiday", "paid_leave", "lop"].includes(exception)) continue;
    const weekday = d.getUTCDay(); if (weekday >= 1 && weekday <= 5) count++;
  }
  return count;
}
export async function calculateLeavePreview(db, employeeId, startDate, endDate) {
  if (!validDate(startDate) || !validDate(endDate) || endDate < startDate || daysBetween(startDate, endDate) > 30) return { error: "Select a valid leave date range.", status: 400 };
  const [balance, employee] = await Promise.all([getBalance(db, employeeId), db.prepare("SELECT system_role FROM employees WHERE id = ?").bind(employeeId).first()]);
  const requestedDays = await countRequestedWorkingDays(db, employeeId, startDate, endDate);
  const isAdmin = employee?.system_role === "admin";
  const leaveType = balance >= requestedDays && requestedDays > 0 ? "paid" : "unpaid";
  return { balanceDays: balance, requestedWorkingDays: requestedDays, leaveType, isAdmin, lwpDays: leaveType === "unpaid" ? requestedDays : 0,
    warning: leaveType === "unpaid" ? (balance <= 0 ? "LWP – Leave Without Pay: you have no accrued paid leave balance." : "LWP – Leave Without Pay: your requested working days exceed your available paid leave balance.") : "Your available paid leave balance covers this request." };
}
export async function getMyLeavePreview(db, employeeId, startDate, endDate) {
  const result = await calculateLeavePreview(db, employeeId, startDate, endDate);
  if (result.error) return json({ error: result.error }, result.status);
  return json(result);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function monthStart(month) { return month + "-01"; }
function monthEnd(month) {
  const [y,m] = month.split("-").map(Number);
  return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);
}
function indiaToday() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));
  return p.year+"-"+p.month+"-"+p.day;
}
function validMonth(v) { return typeof v === "string" && /^\d{4}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v+"-01T00:00:00Z")); }

async function policy(db) {
  const r = await db.prepare("SELECT config_key, config_value FROM leave_policy_config").all();
  return Object.fromEntries((r.results||[]).map(x=>[x.config_key,x.config_value]));
}
async function calculateCycle(db, employee, month, config) {
  const start = monthStart(month), end = monthEnd(month);
  const rows = await db.prepare(`
    SELECT attendance_date, total_worked_minutes, total_worked_hours, attendance_status, has_missing_punch
    FROM daily_attendance WHERE employee_id = ? AND attendance_date >= ? AND attendance_date <= ?
  `).bind(employee.id,start,end).all();
  const exceptions = await db.prepare(`
    SELECT attendance_date, exception_type FROM work_calendar_exceptions
    WHERE attendance_date >= ? AND attendance_date <= ? AND (employee_id IS NULL OR employee_id = ?)
    ORDER BY CASE WHEN employee_id = ? THEN 1 ELSE 0 END
  `).bind(start,end,employee.id,employee.id).all();
  const exceptionMap = new Map();
  for (const e of exceptions.results||[]) exceptionMap.set(e.attendance_date,e.exception_type);
  let days=0, minutes=0;
  for (const a of rows.results||[]) {
    const status = String(a.attendance_status||"").toLowerCase();
    const exception = exceptionMap.get(a.attendance_date);
    const d = new Date(a.attendance_date+"T00:00:00Z").getUTCDay();
    const scheduled = exception === "working_day" || (!["public_holiday","paid_leave","lop"].includes(exception) && d>=1 && d<=5);
    const complete = !a.has_missing_punch && ["present","complete"].includes(status);
    const worked = Number(a.total_worked_minutes||0);
    if (scheduled && complete && worked > 0) { days++; minutes += worked; }
  }
  const hours = Math.round(minutes/60*100)/100;
  const minDays = Number(config.monthly_working_days_required||22);
  const minHours = Number(config.monthly_hours_required||220);
  const effective = String(config.policy_effective_date||"2026-12-01");
  const qualified = start >= effective && days >= minDays && hours >= minHours;
  return {
    employeeId: employee.id, employeeName: employee.full_name, employeeCode: employee.employee_code,
    month, qualifyingWorkingDays: days, qualifyingHours: hours,
    attendanceQualified: days>=minDays, hoursQualified: hours>=minHours,
    accrualDays: qualified ? 1 : 0,
    eligibilityStatus: qualified ? "eligible" : "not_qualified",
    calculationNotes: start < effective ? "Before policy effective date." :
      (qualified ? "Both monthly attendance thresholds met." : "Requires at least "+minDays+" qualifying working days and "+minHours+" verified hours.")
  };
}
export async function previewMonthlyAccruals(db, month) {
  if (!validMonth(month)) return json({error:"Supply month in YYYY-MM format."},400);
  if (monthEnd(month) >= indiaToday()) return json({error:"Only completed calendar months can be accrued."},400);
  const [config, employees] = await Promise.all([
    policy(db),
    db.prepare("SELECT id, full_name, employee_code FROM employees WHERE employment_status='active' ORDER BY full_name").all()
  ]);
  const results=[];
  for (const employee of employees.results||[]) results.push(await calculateCycle(db,employee,month,config));
  return json({month,mode:"preview_only",employees:results,totals:{
    eligible:results.filter(x=>x.accrualDays>0).length,
    notQualified:results.filter(x=>x.accrualDays===0).length,
    proposedDays:results.reduce((n,x)=>n+x.accrualDays,0)
  }});
}
export async function postMonthlyAccruals(db, month, adminId) {
  if (!validMonth(month)) return json({error:"Supply month in YYYY-MM format."},400);
  if (monthEnd(month) >= indiaToday()) return json({error:"Only completed calendar months can be accrued."},400);
  const config=await policy(db);
  const employees=await db.prepare("SELECT id,full_name,employee_code FROM employees WHERE employment_status='active' ORDER BY full_name").all();
  const output=[];
  for (const employee of employees.results||[]) {
    const alreadyPosted = await db.prepare(`
      SELECT id FROM leave_balance_ledger
      WHERE employee_id = ? AND transaction_type = 'accrual'
        AND source_type = 'accrual_cycle' AND source_id = ?
      LIMIT 1
    `).bind(employee.id,month).first();
    if (alreadyPosted) {
      output.push({ employeeId:employee.id, employeeName:employee.full_name, employeeCode:employee.employee_code, month, posted:true, accrualDays:1, eligibilityStatus:"already_posted", calculationNotes:"This monthly accrual was already posted and is locked against duplicate or automatic recalculation." });
      continue;
    }
    const c=await calculateCycle(db,employee,month,config);
    const cycleId=crypto.randomUUID();
    const sourceId=month;
    const statements=[
      db.prepare(`
        INSERT INTO leave_accrual_cycles (id,employee_id,cycle_month,qualifying_working_days,qualifying_hours,attendance_qualified,hours_qualified,accrual_days,eligibility_status,calculation_notes,calculated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
        ON CONFLICT(employee_id,cycle_month) DO UPDATE SET
          qualifying_working_days=excluded.qualifying_working_days, qualifying_hours=excluded.qualifying_hours,
          attendance_qualified=excluded.attendance_qualified,hours_qualified=excluded.hours_qualified,
          accrual_days=excluded.accrual_days,eligibility_status=excluded.eligibility_status,
          calculation_notes=excluded.calculation_notes,calculated_at=CURRENT_TIMESTAMP
      `).bind(cycleId,employee.id,month,c.qualifyingWorkingDays,c.qualifyingHours,c.attendanceQualified?1:0,c.hoursQualified?1:0,c.accrualDays,c.eligibilityStatus,c.calculationNotes),
      db.prepare(`
        INSERT OR IGNORE INTO leave_balance_ledger (id,employee_id,transaction_date,leave_year,transaction_type,quantity_days,source_type,source_id,description,created_by)
        SELECT ?,?,?,?,'accrual',?,'accrual_cycle',?,?,?
        WHERE ? = 1
      `).bind(crypto.randomUUID(),employee.id,monthEnd(month),Number(month.slice(0,4)),c.accrualDays,sourceId,"Monthly accrual for "+month,adminId,c.accrualDays)
    ];
    await db.batch(statements);
    output.push(c);
  }
  return json({ok:true,month,processed:output.length,credited:output.filter(x=>x.accrualDays>0).length,results:output});
}
