
import {
  jibbleConnectivityCheck,
  jibbleTimeEntriesCheck,
  fetchJibbleTimeEntries,
  fetchJibblePeople
} from "./services/jibble.js";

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
  if (typeof a !== "string" || typeof b !== "string" ||
      a.length !== b.length) return false;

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
    ? supplied.slice(7) : "";

  return expected && safeEqual(bearer, expected);
}

function validDate(value) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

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

async function importJibbleEntries(env, startDate, endDate) {
  const db = env.DB;

  if (!db) throw new Error("D1 database binding DB is missing");

  const importId = crypto.randomUUID();
  const startedAt = new Date().toISOString();

  await db.prepare(`
    INSERT INTO attendance_imports
      (id, source, started_at, status, records_received)
    VALUES (?, 'jibble', ?, 'running', 0)
  `).bind(importId, startedAt).run();

  try {
    const result = await fetchJibbleTimeEntries(
      env, startDate, endDate
    );

    const entries = result.entries;
    let processed = 0;

    // Small batches keep each D1 batch manageable.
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
          records_received = ?
      WHERE id = ?
    `).bind(
      new Date().toISOString(),
      processed,
      importId
    ).run();

    return {
      importId,
      status: "success",
      startDate,
      endDate,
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return json({
        application: "Kall Trip HR",
        status: "running",
        checkpoint: "A"
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ status: "ok" });
    }

    if (url.pathname.startsWith("/_admin/")) {
      if (!authorized(request, env)) {
        return json({ error: "Unauthorized" }, 401);
      }

      try {

        // Preview Jibble directory without importing employee records.
        if (request.method === "GET" &&
            url.pathname === "/_admin/jibble-people-preview") {
          const result = await fetchJibblePeople(env);

          return json({
            ok: true,
            totalCount: result.totalCount,
            people: result.people
          });
        }

        if (request.method === "GET" &&
            url.pathname === "/_admin/jibble-check") {
          return json({
            ok: true,
            jibble: await jibbleConnectivityCheck(env)
          });
        }

        if (request.method === "GET" &&
            url.pathname === "/_admin/jibble-time-check") {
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

        if (request.method === "POST" &&
            url.pathname === "/_admin/jibble-import") {
          let body;

          try {
            body = await request.json();
          } catch {
            return json({
              error: "Request body must be valid JSON"
            }, 400);
          }

          const { startDate, endDate } = body || {};

          if (!validDate(startDate) || !validDate(endDate)) {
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
            env, startDate, endDate
          );

          return json({ ok: true, import: result });
        }

      } catch (error) {
        console.error(
          "Admin operation failed:",
          error?.message || "Unknown error"
        );

        return json({
          ok: false,
          error: "Operation failed. Check Worker logs."
        }, 502);
      }
    }

    return json({ error: "Not found" }, 404);
  }
};
