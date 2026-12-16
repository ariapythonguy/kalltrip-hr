
function parseTime(value) {
  if (!value) return null;

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function getIndiaDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function calculateDay(entries, isToday) {
  const sorted = [...entries].sort((a, b) => {
    return (parseTime(a.entry_time_utc) ?? 0) -
      (parseTime(b.entry_time_utc) ?? 0);
  });

  let openIn = null;
  let totalMilliseconds = 0;
  let unmatchedIns = 0;
  let unmatchedOuts = 0;
  let firstIn = null;
  let lastOut = null;
  let validPairs = 0;

  for (const entry of sorted) {
    const type = String(entry.entry_type || "").toLowerCase();
    const timestamp = parseTime(entry.entry_time_utc);

    if (type !== "in" && type !== "out") {
      unmatchedOuts++;
      continue;
    }

    if (timestamp === null) {
      if (type === "in") unmatchedIns++;
      else unmatchedOuts++;
      continue;
    }

    if (type === "in") {
      if (firstIn === null) {
        firstIn = entry.local_time || entry.entry_time_utc;
      }

      if (openIn !== null) {
        unmatchedIns++;
      }

      openIn = {
        timestamp,
        localTime: entry.local_time || entry.entry_time_utc
      };

    } else {
      lastOut = entry.local_time || entry.entry_time_utc;

      if (openIn === null) {
        unmatchedOuts++;
        continue;
      }

      const duration = timestamp - openIn.timestamp;

      if (duration < 0) {
        unmatchedOuts++;
        openIn = null;
        continue;
      }

      totalMilliseconds += duration;
      validPairs++;
      openIn = null;
    }
  }

  if (openIn !== null) {
    unmatchedIns++;
  }

  const totalMinutes = Math.round(
    totalMilliseconds / 60000
  );

  const isOpen =
    isToday &&
    unmatchedIns > 0 &&
    unmatchedOuts === 0 &&
    openIn !== null;

  const hasMissingPunch =
    !isOpen && (unmatchedIns > 0 || unmatchedOuts > 0);

  let status = "present";

  if (isOpen) {
    status = "open";
  } else if (hasMissingPunch) {
    status = "incomplete";
  }

  return {
    firstIn,
    lastOut,
    totalMinutes,
    validPairs,
    unmatchedIns,
    unmatchedOuts,
    hasMissingPunch,
    isOpen,
    status
  };
}

export async function calculateAttendance(
  db,
  startDate,
  endDate
) {
  if (!db) {
    throw new Error("D1 database binding DB is missing");
  }

  const today = getIndiaDate();

  const result = await db.prepare(`
    SELECT
      e.id AS employee_id,
      e.full_name,
      j.belongs_to_date,
      j.entry_type,
      j.entry_time_utc,
      j.local_time,
      j.jibble_entry_id
    FROM jibble_time_entries j
    INNER JOIN employees e
      ON e.jibble_person_id = j.jibble_person_id
    WHERE e.employment_status = 'active'
      AND j.belongs_to_date >= ?
      AND j.belongs_to_date <= ?
    ORDER BY
      e.id,
      j.belongs_to_date,
      j.entry_time_utc
  `).bind(startDate, endDate).all();

  const rows = result.results || [];
  const days = new Map();

  for (const row of rows) {
    const key = `${row.employee_id}|${row.belongs_to_date}`;

    if (!days.has(key)) {
      days.set(key, {
        employeeId: row.employee_id,
        date: row.belongs_to_date,
        entries: []
      });
    }

    days.get(key).entries.push(row);
  }

  let calculated = 0;
  let incomplete = 0;
  let present = 0;
  let open = 0;

  for (const day of days.values()) {
    const summary = calculateDay(
      day.entries,
      day.date === today
    );

    const notes = {
      validPairs: summary.validPairs,
      unmatchedIns: summary.unmatchedIns,
      unmatchedOuts: summary.unmatchedOuts,
      openShift: summary.isOpen,
      calculation: "elapsed_time_without_break_deduction"
    };

    await db.prepare(`
      INSERT INTO daily_attendance (
        id,
        employee_id,
        attendance_date,
        first_in,
        last_out,
        total_worked_minutes,
        total_worked_hours,
        entry_count,
        has_missing_punch,
        late_minutes,
        attendance_status,
        calculation_notes,
        source_entry_count,
        calculated_at,
        updated_at
      )
      VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT(employee_id, attendance_date)
      DO UPDATE SET
        first_in = excluded.first_in,
        last_out = excluded.last_out,
        total_worked_minutes = excluded.total_worked_minutes,
        total_worked_hours = excluded.total_worked_hours,
        entry_count = excluded.entry_count,
        has_missing_punch = excluded.has_missing_punch,
        attendance_status = excluded.attendance_status,
        calculation_notes = excluded.calculation_notes,
        source_entry_count = excluded.source_entry_count,
        calculated_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    `).bind(
      crypto.randomUUID(),
      day.employeeId,
      day.date,
      summary.firstIn,
      summary.lastOut,
      summary.totalMinutes,
      Number((summary.totalMinutes / 60).toFixed(2)),
      day.entries.length,
      summary.hasMissingPunch ? 1 : 0,
      summary.status,
      JSON.stringify(notes),
      day.entries.length
    ).run();

    calculated++;

    if (summary.status === "open") {
      open++;
    } else if (summary.status === "incomplete") {
      incomplete++;
    } else {
      present++;
    }
  }

  return {
    startDate,
    endDate,
    sourceEntriesRead: rows.length,
    employeeDaysCalculated: calculated,
    presentDays: present,
    openDays: open,
    incompleteDays: incomplete
  };
}
