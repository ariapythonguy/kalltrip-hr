import { calculateLeavePreview } from "./leave-entitlements.js";\n\nfunction json(data, status = 200) {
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

export async function createLeaveRequest(request, db, employeeId) {
  const body = await readBody(request);
  const startDate = body?.startDate;
  const endDate = body?.endDate;
  const reason = String(body?.reason || "").trim();
  const leaveType = body?.leaveType === "unpaid" ? "unpaid" : "paid";\n  const preview = await calculateLeavePreview(db, employeeId, startDate, endDate);\n  if (preview.error) return json({ error: preview.error }, preview.status);\n  if (leaveType !== preview.leaveType) {\n    return json({ error: preview.warning + " Please refresh the form and submit the suggested leave category." }, 409);\n  }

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
  if (!["approved", "rejected"].includes(decision)) {
    return json({ error: "Decision must be approved or rejected." }, 400);
  }
  if (notes.length > 1000) return json({ error: "Admin notes must be 1,000 characters or fewer." }, 400);

  const result = await db.prepare(`
    UPDATE leave_requests
    SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
        admin_notes = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'pending'
  `).bind(decision, adminId, notes || null, requestId).run();

  if (!result.meta?.changes) {
    return json({ error: "Request not found or it has already been reviewed or cancelled." }, 409);
  }
  return json({ ok: true, message: "Leave request " + decision + "." });
}
