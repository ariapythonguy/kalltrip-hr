import { calculateLeavePreview, countRequestedWorkingDays } from "./leave-entitlements.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}

export async function listMyLeaveRequests(db, employeeId) {
  const result = await db.prepare(`
    SELECT id, start_date, end_date, leave_type, reason, status,
           reviewed_at, admin_notes, created_at, updated_at
    FROM leave_requests
    WHERE employee_id = ?
    ORDER BY created_at DESC
    LIMIT 100
  `).bind(employeeId).all();
  return json({ requests: result.results || [] });
}

export async function createLeaveRequest(request, db, employeeId, systemRole) {
  const body = await readBody(request);
  const startDate = body?.startDate;
  const endDate = body?.endDate;
  const reason = String(body?.reason || "").trim();
  const preview = await calculateLeavePreview(db, employeeId, startDate, endDate);
  if (preview.error) return json({ error: preview.error }, preview.status);
  const leaveType = systemRole === "admin" && ["paid", "unpaid"].includes(body?.leaveType)
    ? body.leaveType
    : preview.leaveType;

  if (!validDate(startDate) || !validDate(endDate) || endDate < startDate) {
    return json({ error: "Please enter a valid leave date range." }, 400);
  }
  if ((Date.parse(endDate + "T00:00:00Z") - Date.parse(startDate + "T00:00:00Z")) / 86400000 > 30) {
    return json({ error: "A single request cannot exceed 31 calendar days." }, 400);
  }
  if (reason.length > 1000) return json({ error: "Reason must be 1,000 characters or fewer." }, 400);

  const overlap = await db.prepare(`
    SELECT id FROM leave_requests
    WHERE employee_id = ?
      AND status IN ('pending', 'approved')
      AND start_date <= ? AND end_date >= ?
    LIMIT 1
  `).bind(employeeId, endDate, startDate).first();

  if (overlap) return json({ error: "You already have a pending or approved request overlapping these dates." }, 409);

  const id = crypto.randomUUID();
  await db.prepare(`
    INSERT INTO leave_requests (id, employee_id, start_date, end_date, leave_type, reason)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(id, employeeId, startDate, endDate, leaveType, reason || null).run();

  return json({ ok: true, id, message: "Your leave request has been submitted." }, 201);
}

export async function cancelLeaveRequest(db, employeeId, requestId) {
  if (!requestId) return json({ error: "Leave request ID is required." }, 400);

  const result = await db.prepare(`
    UPDATE leave_requests
    SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND employee_id = ? AND status = 'pending'
  `).bind(requestId, employeeId).run();

  if (!result.meta?.changes) {
    const row = await db.prepare(`
      SELECT status FROM leave_requests WHERE id = ? AND employee_id = ?
    `).bind(requestId, employeeId).first();

    if (!row) return json({ error: "Leave request not found." }, 404);
    return json({ error: "Only pending requests can be cancelled. This request has already been reviewed." }, 409);
  }

  return json({ ok: true, message: "Leave request cancelled." });
}


export async function listCompanyLeaveCalendar(db, month) {
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return json({ error: "Select a valid calendar month." }, 400);
  }
  const [year, monthNumber] = month.split("-").map(Number);
  const start = month + "-01";
  const end = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  const [leaveResult, holidayResult] = await Promise.all([
    db.prepare(`
      SELECT lr.id, lr.start_date, lr.end_date, lr.leave_type,
             e.full_name, e.employee_code, e.department
      FROM leave_requests lr
      JOIN employees e ON e.id = lr.employee_id
      WHERE lr.status = 'approved'
        AND lr.start_date <= ? AND lr.end_date >= ?
      ORDER BY lr.start_date, e.full_name
      LIMIT 500
    `).bind(end, start).all(),
    db.prepare(`
      SELECT id, attendance_date, title, exception_type, hours_credit, notes
      FROM work_calendar_exceptions
      WHERE employee_id IS NULL
        AND attendance_date >= ? AND attendance_date <= ?
      ORDER BY attendance_date
    `).bind(start, end).all()
  ]);
  return json({
    month,
    holidays: holidayResult.results || [],
    approvedLeaves: leaveResult.results || []
  });
}

export async function listAllLeaveRequests(db) {
  const result = await db.prepare(`
    SELECT lr.id, lr.employee_id, e.full_name, e.employee_code, e.department,
           lr.start_date, lr.end_date, lr.leave_type, lr.reason, lr.status,
           lr.created_at, lr.reviewed_at, lr.admin_notes
    FROM leave_requests lr
    JOIN employees e ON e.id = lr.employee_id
    ORDER BY CASE lr.status WHEN 'pending' THEN 0 ELSE 1 END, lr.created_at DESC
    LIMIT 300
  `).all();
  return json({ requests: result.results || [] });
}

export async function reviewLeaveRequest(request, db, adminId, requestId) {
  const body = await readBody(request);
  const decision = body?.decision;
  const notes = String(body?.adminNotes || "").trim();
  if (!["approved", "rejected"].includes(decision)) return json({ error: "Decision must be approved or rejected." }, 400);
  if (notes.length > 1000) return json({ error: "Admin notes must be 1,000 characters or fewer." }, 400);

  const leave = await db.prepare(`
    SELECT id, employee_id, start_date, end_date, leave_type, status
    FROM leave_requests WHERE id = ?
  `).bind(requestId).first();
  if (!leave) return json({ error: "Leave request not found." }, 404);
  if (leave.status !== "pending") return json({ error: "Request has already been reviewed or cancelled." }, 409);

  let requestedDays = 0;
  if (decision === "approved" && leave.leave_type === "paid") {
    requestedDays = await countRequestedWorkingDays(db, leave.employee_id, leave.start_date, leave.end_date);
    const balance = await db.prepare(`
      SELECT COALESCE(SUM(quantity_days),0) AS balance FROM leave_balance_ledger WHERE employee_id = ?
    `).bind(leave.employee_id).first();
    if (Number(balance?.balance || 0) < requestedDays) {
      return json({ error: "Insufficient paid leave balance. Change this request to unpaid leave or adjust the balance before approval." }, 409);
    }
  }

  const statements = [
    db.prepare(`
      UPDATE leave_requests
      SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
          admin_notes = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending'
    `).bind(decision, adminId, notes || null, requestId)
  ];
  if (decision === "approved" && leave.leave_type === "paid" && requestedDays > 0) {
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO leave_balance_ledger
        (id, employee_id, transaction_date, leave_year, transaction_type, quantity_days, source_type, source_id, description, created_by)
      SELECT ?, ?, ?, ?, 'leave_used', ?, 'leave_request', ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM leave_requests WHERE id = ? AND status = 'approved')
    `).bind(crypto.randomUUID(), leave.employee_id, leave.start_date, Number(leave.start_date.slice(0,4)), -requestedDays, requestId, "Approved paid leave ("+requestedDays+" day(s))", adminId, requestId));
  }
  await db.batch(statements);
  const final = await db.prepare("SELECT status FROM leave_requests WHERE id = ?").bind(requestId).first();
  if (final?.status !== decision) return json({ error: "Request was reviewed by another administrator. Refresh and check its status." }, 409);
  return json({ ok: true, message: "Request " + decision + (requestedDays ? "; "+requestedDays+" paid leave day(s) deducted." : ".") });
}
