import {
  jibbleConnectivityCheck,
  jibbleTimeEntriesCheck,
  fetchJibbleTimeEntries,
  fetchJibblePeople,
  inspectJibbleHolidayMetadata,
  inspectJibbleHolidayCalendar,
  inspectJibbleCalendarAndLeave
} from "./services/jibble.js";

import {
  calculateAttendance
} from "./services/attendance.js";

import {
  requestLoginOtp,
  verifyLoginOtp,
  getCurrentEmployee,
  logoutEmployee
} from "./services/auth.js";

import {
  listMyLeaveRequests,
  createLeaveRequest,
  cancelLeaveRequest,
  listAllLeaveRequests,
  reviewLeaveRequest,
  listCompanyLeaveCalendar
} from "./services/leave.js";

import { getMyLeavePreview, previewMonthlyAccruals, postMonthlyAccruals } from "./services/leave-entitlements.js";

import {
  getMyMonthlyStatistics,
  getAdminMonthlyStatistics,
  getAdminEmployeeStatistics
} from "./services/statistics.js";



function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}


function safeEqual(a, b) {
  if (
    typeof a !== "string" ||
    typeof b !== "string" ||
    a.length !== b.length
  ) return false;

  let mismatch = 0;

  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return mismatch === 0;
}


function authorized(request, env) {
  const expected = env.HR_DIAGNOSTIC_TOKEN;
  const supplied = request.headers.get("authorization") || "";

  const bearer = supplied.startsWith("Bearer ")
    ? supplied.slice(7)
    : "";

  return expected && safeEqual(bearer, expected);
}


function validDate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) return false;

  const date = new Date(`${value}T00:00:00Z`);

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}


function daysBetween(start, end) {
  return (
    Date.parse(`${end}T00:00:00Z`) -
    Date.parse(`${start}T00:00:00Z`)
  ) / 86400000;
}


function addDays(value, numberOfDays) {
  const date = new Date(`${value}T00:00:00Z`);

  date.setUTCDate(
    date.getUTCDate() + numberOfDays
  );

  return date.toISOString().slice(0, 10);
}


// Get today's date in India.
function getIndiaDate() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = {};

  for (const part of parts) {
    values[part.type] = part.value;
  }

  return `${values.year}-${values.month}-${values.day}`;
}


// Return only active HR employees linked to Jibble.
async function getActiveJibblePeople(db) {
  const result = await db.prepare(`
    SELECT id, full_name, jibble_person_id
    FROM employees
    WHERE employment_status = 'active'
      AND jibble_person_id IS NOT NULL
      AND jibble_person_id != ''
  `).all();

  return result.results || [];
}


// Import Jibble attendance for a specified date range.
async function importJibbleEntries(env, startDate, endDate) {
  const db = env.DB;

  if (!db) {
    throw new Error("D1 database binding DB is missing");
  }

  const importId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  await db.prepare(`
    INSERT INTO attendance_imports (
      id,
      source,
      started_at,
      status,
      records_received,
      start_date,
      end_date
    )
    VALUES (?, 'jibble', ?, 'running', 0, ?, ?)
  `).bind(
    importId,
    startedAt,
    startDate,
    endDate
  ).run();

  try {
    const activePeople = await getActiveJibblePeople(db);

    const activeJibbleIds = new Set(
      activePeople.map(person => person.jibble_person_id)
    );

    await db.prepare(`
      UPDATE attendance_imports
      SET active_people_count = ?
      WHERE id = ?
    `).bind(
      activePeople.length,
      importId
    ).run();

    const result = await fetchJibbleTimeEntries(
      env,
      startDate,
      endDate
    );

    if (!Array.isArray(result.entries)) {
      throw new Error("Unexpected Jibble attendance response");
    }

    // Exclude former employees and profiles not in the HR directory.
    const entries = result.entries.filter(entry =>
      activeJibbleIds.has(entry.personId)
    );

    let processed = 0;

    // Write records in small D1 batches.
    for (let i = 0; i < entries.length; i += 50) {
      const chunk = entries.slice(i, i + 50);

      const statements = chunk.map(entry => {
        if (!entry.id || !entry.personId) {
          throw new Error(
            "A Jibble entry is missing its ID or person ID"
          );
        }

        return db.prepare(`
          INSERT INTO jibble_time_entries (
            jibble_entry_id,
            jibble_person_id,
            entry_type,
            entry_time_utc,
            local_time,
            belongs_to_date,
            raw_json,
            imported_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(jibble_entry_id) DO UPDATE SET
            jibble_person_id = excluded.jibble_person_id,
            entry_type = excluded.entry_type,
            entry_time_utc = excluded.entry_time_utc,
            local_time = excluded.local_time,
            belongs_to_date = excluded.belongs_to_date,
            raw_json = excluded.raw_json,
            imported_at = CURRENT_TIMESTAMP
        `).bind(
          entry.id,
          entry.personId,
          entry.type ?? null,
          entry.time ?? null,
          entry.localTime ?? null,
          entry.belongsToDate ?? null,
          JSON.stringify(entry)
        );
      });

      await db.batch(statements);

      processed += chunk.length;
    }

    await db.prepare(`
      UPDATE attendance_imports
      SET completed_at = ?,
          status = 'success',
          records_received = ?,
          records_fetched = ?,
          active_people_count = ?
      WHERE id = ?
    `).bind(
      new Date().toISOString(),
      processed,
      result.entries.length,
      activePeople.length,
      importId
    ).run();

    return {
      importId,
      status: "success",
      startDate,
      endDate,
      activePeopleCount: activePeople.length,
      recordsFetched: result.entries.length,
      recordsReceived: processed,
      pagesFetched: result.pagesFetched,
      jibbleReportedTotal: result.reportedTotal
    };

  } catch (error) {
    await db.prepare(`
      UPDATE attendance_imports
      SET completed_at = ?,
          status = 'failed',
          error_summary = ?
      WHERE id = ?
    `).bind(
      new Date().toISOString(),
      String(error?.message || "Unknown error").slice(0, 500),
      importId
    ).run();

    throw error;
  }
}


// Read the last successfully completed date.
async function getSyncCheckpoint(db) {
  const row = await db.prepare(`
    SELECT last_successful_date
    FROM attendance_sync_state
    WHERE id = 1
  `).first();

  if (!row || !validDate(row.last_successful_date)) {
    throw new Error(
      "Attendance sync checkpoint is missing or invalid"
    );
  }

  return row.last_successful_date;
}


// Recover missing dates and re-import the latest 7 calendar days.
async function runCatchUp(env) {
  const db = env.DB;

  if (!db) {
    throw new Error("D1 database binding DB is missing");
  }

  const today = getIndiaDate();

  let checkpoint = await getSyncCheckpoint(db);

  const batches = [];
  const maxBatchesPerRun = 10;

  // PHASE 1: Recover all outstanding dates after checkpoint.
  while (
    checkpoint < today &&
    batches.length < maxBatchesPerRun
  ) {
    const startDate = addDays(checkpoint, 1);
    const proposedEnd = addDays(startDate, 30);

    const endDate =
      proposedEnd < today ? proposedEnd : today;

    const result = await importJibbleEntries(
      env,
      startDate,
      endDate
    );

    // Advance checkpoint only after successful import.
    await db.prepare(`
      UPDATE attendance_sync_state
      SET last_successful_date = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `).bind(endDate).run();

    checkpoint = endDate;

    batches.push({
      type: "checkpoint_recovery",
      ...result
    });
  }

  // PHASE 2: Re-import the latest 7 calendar days.
  // This captures recent corrections made in Jibble.
  const rollingStart = addDays(today, -6);

  const rollingResult = await importJibbleEntries(
    env,
    rollingStart,
    today
  );

  batches.push({
    type: "rolling_7_day_resync",
    ...rollingResult
  });

  return {
    status: checkpoint >= today
      ? "caught_up"
      : "more_pending",

    lastSuccessfulDate: checkpoint,
    today,

    rollingResync: {
      startDate: rollingStart,
      endDate: today,
      status: rollingResult.status
    },

    batches
  };
}


// Admin monitoring information.
async function getSyncStatus(db) {
  const checkpoint = await db.prepare(`
    SELECT last_successful_date, updated_at
    FROM attendance_sync_state
    WHERE id = 1
  `).first();

  const imports = await db.prepare(`
    SELECT
      id,
      started_at,
      completed_at,
      status,
      start_date,
      end_date,
      active_people_count,
      records_fetched,
      records_received,
      error_summary
    FROM attendance_imports
    WHERE source = 'jibble'
    ORDER BY started_at DESC
    LIMIT 20
  `).all();

  return {
    checkpoint,
    recentImports: imports.results || []
  };
}


export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return env.ASSETS.fetch(new Request(new URL("/login.html", request.url), request));
    }

    if (
      request.method === "GET" &&
      url.pathname === "/health"
    ) {
      return json({ status: "ok" });
    }

    // Employee OTP authentication API.
    if (url.pathname === "/api/auth/request-otp" && request.method === "POST") {
      try {
        return await requestLoginOtp(request, env);
      } catch (error) {
        console.error("OTP request failed:", error?.message || "Unknown error");
        return json({ error: "Unable to process the login request." }, 500);
      }
    }

    if (url.pathname === "/api/auth/verify-otp" && request.method === "POST") {
      try {
        return await verifyLoginOtp(request, env);
      } catch (error) {
        console.error("OTP verification failed:", error?.message || "Unknown error");
        return json({ error: "Unable to verify the login code." }, 500);
      }
    }

    if (url.pathname === "/api/auth/me" && request.method === "GET") {
      try {
        const employee = await getCurrentEmployee(request, env);
        if (!employee) return json({ authenticated: false }, 401);
        return json({ authenticated: true, employee });
      } catch (error) {
        console.error("Session lookup failed:", error?.message || "Unknown error");
        return json({ error: "Unable to check the login session." }, 500);
      }
    }

    if (url.pathname === "/api/auth/logout" && request.method === "POST") {
      try {
        return await logoutEmployee(request, env);
      } catch (error) {
        console.error("Logout failed:", error?.message || "Unknown error");
        return json({ error: "Unable to sign out." }, 500);
      }
    } 

    if (url.pathname === "/api/leave/preview" && request.method === "GET") {
      const employee = await getCurrentEmployee(request, env);
      if (!employee) return json({ error: "Unauthorized" }, 401);
      return await getMyLeavePreview(env.DB, employee.id, url.searchParams.get("startDate"), url.searchParams.get("endDate"));
    }

// Employee leave request APIs.
    if (url.pathname === "/api/leave/requests" && request.method === "GET") {
      const employee = await getCurrentEmployee(request, env);
      if (!employee) return json({ error: "Unauthorized" }, 401);
      return await listMyLeaveRequests(env.DB, employee.id);
    }

    if (url.pathname === "/api/leave/requests" && request.method === "POST") {
      const employee = await getCurrentEmployee(request, env);
      if (!employee) return json({ error: "Unauthorized" }, 401);
      return await createLeaveRequest(request, env.DB, employee.id, employee.role || employee.system_role);
    }

    if (url.pathname.startsWith("/api/leave/requests/") &&
        url.pathname.endsWith("/cancel") && request.method === "POST") {
      const employee = await getCurrentEmployee(request, env);
      if (!employee) return json({ error: "Unauthorized" }, 401);
      const requestId = url.pathname.split("/")[4];
      return await cancelLeaveRequest(env.DB, employee.id, requestId);
    }

    // Employee self-service monthly attendance and leave statistics.
    if (url.pathname === "/api/statistics/me" && request.method === "GET") {
      const employee = await getCurrentEmployee(request, env);
      if (!employee) return json({ error: "Unauthorized" }, 401);
      const month = url.searchParams.get("month") || getIndiaDate().slice(0, 7);
      return await getMyMonthlyStatistics(env.DB, employee.id, month);
    }

    // Admin-only employee statistics and detailed history.
    if (url.pathname.startsWith("/api/admin/statistics/")) {
      const employee = await getCurrentEmployee(request, env);
      if (!employee || employee.role !== "admin") {
        return json({ error: "Admin access required." }, 403);
      }

      const month = url.searchParams.get("month") || getIndiaDate().slice(0, 7);
      if (url.pathname === "/api/admin/statistics/month" && request.method === "GET") {
        return await getAdminMonthlyStatistics(env.DB, month);
      }

      const detailMatch = url.pathname.match(/^\/api\/admin\/statistics\/employee\/([^/]+)$/);
      if (detailMatch && request.method === "GET") {
        return await getAdminEmployeeStatistics(env.DB, detailMatch[1], month);
      }
    }

    // Admin-only leave review APIs.
    if (url.pathname.startsWith("/api/admin/leave/")) {
      const employee = await getCurrentEmployee(request, env);
      if (!employee || employee.role !== "admin") {
        return json({ error: "Admin access required." }, 403);
      }

      if (url.pathname === "/api/admin/leave/accrual-preview" && request.method === "GET") {
        return await previewMonthlyAccruals(env.DB, url.searchParams.get("month"));
      }

      if (url.pathname === "/api/admin/leave/accrual-post" && request.method === "POST") {
        let body;
        try { body = await request.json(); } catch { return json({ error: "Request body must be valid JSON." }, 400); }
        return await postMonthlyAccruals(env.DB, body?.month, employee.id);
      }

      if (url.pathname === "/api/admin/leave/requests" && request.method === "GET") {
        return await listAllLeaveRequests(env.DB);
      }

      if (url.pathname === "/api/admin/leave/calendar" && request.method === "GET") {
        return await listCompanyLeaveCalendar(env.DB, url.searchParams.get("month"));
      }

      const match = url.pathname.match(/^\/api\/admin\/leave\/requests\/([^/]+)\/review$/);
      if (match && request.method === "POST") {
        return await reviewLeaveRequest(request, env.DB, employee.id, match[1]);
      }
    }

    if (url.pathname.startsWith("/_admin/")) {
      if (!authorized(request, env)) {
        return json({ error: "Unauthorized" }, 401);
      }

      try {

        // Read-only Jibble holiday API metadata diagnostic.
        if (
          request.method === "GET" &&
          url.pathname === "/_admin/jibble-holiday-metadata"
        ) {
          return json({
            ok: true,
            diagnostic: await inspectJibbleHolidayMetadata(env)
          });
        }
// new code for checking 
        if (url.pathname === "/_admin/jibble-calendar-leave-preview" && request.method === "GET") {
  const result = await inspectJibbleCalendarAndLeave(env);
  return json({ ok: true, diagnostic: result });
}

        // Read-only preview of the Jibble holiday calendar.
        if (
          request.method === "GET" &&
          url.pathname === "/_admin/jibble-holiday-calendar"
        ) {
          return json({
            ok: true,
            diagnostic: await inspectJibbleHolidayCalendar(env)
          });
        }


        // Jibble people directory preview.
        if (
          request.method === "GET" &&
          url.pathname === "/_admin/jibble-people-preview"
        ) {
          const result = await fetchJibblePeople(env);

          return json({
            ok: true,
            totalCount: result.totalCount,
            people: result.people
          });
        }


        // Jibble connectivity diagnostic.
        if (
          request.method === "GET" &&
          url.pathname === "/_admin/jibble-check"
        ) {
          return json({
            ok: true,
            jibble: await jibbleConnectivityCheck(env)
          });
        }


        // Attendance diagnostic for a particular date.
        if (
          request.method === "GET" &&
          url.pathname === "/_admin/jibble-time-check"
        ) {
          const date = url.searchParams.get("date");

          if (!validDate(date)) {
            return json({
              error: "Supply a valid date=YYYY-MM-DD"
            }, 400);
          }

          return json({
            ok: true,
            jibble: await jibbleTimeEntriesCheck(env, date)
          });
        }


        // Sync history and checkpoint monitoring.
        if (
          request.method === "GET" &&
          url.pathname === "/_admin/jibble-sync-status"
        ) {
          return json({
            ok: true,
            sync: await getSyncStatus(env.DB)
          });
        }


        // Start or resume historical backfill and rolling sync.
        if (
          request.method === "POST" &&
          url.pathname === "/_admin/jibble-sync-now"
        ) {
          const result = await runCatchUp(env);

          return json({
            ok: true,
            sync: result
          });
        }


        // Calculate daily attendance summaries.
        if (
          request.method === "POST" &&
          url.pathname === "/_admin/attendance-calculate"
        ) {
          let body;

          try {
            body = await request.json();
          } catch {
            return json({
              error: "Request body must be valid JSON"
            }, 400);
          }

          const { startDate, endDate } = body || {};

          if (
            !validDate(startDate) ||
            !validDate(endDate)
          ) {
            return json({
              error:
                "Supply valid startDate and endDate in YYYY-MM-DD format"
            }, 400);
          }

          if (endDate < startDate) {
            return json({
              error: "endDate cannot be before startDate"
            }, 400);
          }

          if (daysBetween(startDate, endDate) > 30) {
            return json({
              error:
                "Maximum calculation range is 31 calendar days"
            }, 400);
          }

          const result = await calculateAttendance(
            env.DB,
            startDate,
            endDate
          );

          return json({
            ok: true,
            attendance: result
          });
        }


        // Manual attendance import.
        if (
          request.method === "POST" &&
          url.pathname === "/_admin/jibble-import"
        ) {
          let body;

          try {
            body = await request.json();
          } catch {
            return json({
              error: "Request body must be valid JSON"
            }, 400);
          }

          const { startDate, endDate } = body || {};

          if (
            !validDate(startDate) ||
            !validDate(endDate)
          ) {
            return json({
              error:
                "Supply valid startDate and endDate in YYYY-MM-DD format"
            }, 400);
          }

          if (endDate < startDate) {
            return json({
              error: "endDate cannot be before startDate"
            }, 400);
          }

          if (daysBetween(startDate, endDate) > 30) {
            return json({
              error: "Maximum import range is 31 calendar days"
            }, 400);
          }

          const result = await importJibbleEntries(
            env,
            startDate,
            endDate
          );

          return json({
            ok: true,
            import: result
          });
        }

      } catch (error) {
        console.error(
          "Admin operation failed:",
          error?.message || "Unknown error"
        );

        return json({
          ok: false,
          error: String(error?.message || "Operation failed")
        }, 502);
      }
    }

    if (request.method === "GET" && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return json({ error: "Not found" }, 404);
  },


  // Cloudflare scheduled Cron handler.
  async scheduled(controller, env, ctx) {
    const syncPromise = runCatchUp(env)
      .then(async result => {
        console.log(
          "Scheduled Jibble catch-up result:",
          JSON.stringify(result)
        );

        // Rebuild attendance summaries after importing Jibble entries.
        // The rolling window also picks up late punches and corrections.
        const today = getIndiaDate();
        const calculationStart = addDays(today, -6);

        const attendance = await calculateAttendance(
          env.DB,
          calculationStart,
          today
        );

        console.log(
          "Scheduled attendance calculation result:",
          JSON.stringify({
            startDate: calculationStart,
            endDate: today,
            ...attendance
          })
        );
      })
      .catch(error => {
        console.error(
          "Scheduled Jibble sync or attendance calculation failed:",
          error?.message || "Unknown error"
        );

        throw error;
      });

    ctx.waitUntil(syncPromise);
  }
};
