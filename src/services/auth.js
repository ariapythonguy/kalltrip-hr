import { sendLoginOtpEmail } from "./email.js";

const OTP_LIFETIME_MS = 5 * 60 * 1000;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_LIFETIME_DAYS = 7;
const SESSION_COOKIE = "kalltrip_hr_session";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers
    }
  });
}

function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)]
    .map(value => value.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256(value) {
  const data = new TextEncoder().encode(value);
  return bytesToHex(await crypto.subtle.digest("SHA-256", data));
}

function randomOtp() {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return String(values[0] % 1000000).padStart(6, "0");
}

function randomToken() {
  const values = new Uint8Array(32);
  crypto.getRandomValues(values);
  return [...values].map(value => value.toString(16).padStart(2, "0")).join("");
}

function cookieHeader(token, maxAge) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function getCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return "";
}

function validEmail(value) {
  return typeof value === "string" &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export async function requestLoginOtp(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Please enter a valid email address." }, 400);
  }

  const email = String(body?.email || "").trim().toLowerCase();
  if (!validEmail(email)) {
    return json({ error: "Please enter a valid email address." }, 400);
  }

  const employee = await env.DB.prepare(`
    SELECT id, email, full_name
    FROM employees
    WHERE lower(email) = ?
      AND employment_status = 'active'
    LIMIT 1
  `).bind(email).first();

  // Do not reveal whether an email belongs to an employee.
  if (!employee) {
    return json({
      ok: true,
      message: "If this email belongs to an active employee, a login code will be sent."
    });
  }

  const recent = await env.DB.prepare(`
    SELECT created_at
    FROM employee_auth_otps
    WHERE employee_id = ?
      AND created_at >= datetime('now', '-60 seconds')
    ORDER BY created_at DESC
    LIMIT 1
  `).bind(employee.id).first();

  if (recent) {
    return json({
      error: "Please wait 60 seconds before requesting another code."
    }, 429);
  }

  const otp = randomOtp();
  const otpHash = await sha256(`${employee.id}:${otp}`);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + OTP_LIFETIME_MS).toISOString();

  await env.DB.prepare(`
    UPDATE employee_auth_otps
    SET consumed_at = ?
    WHERE employee_id = ?
      AND consumed_at IS NULL
  `).bind(now.toISOString(), employee.id).run();

  await env.DB.prepare(`
    INSERT INTO employee_auth_otps (
      id, employee_id, email, otp_hash, expires_at, attempts
    ) VALUES (?, ?, ?, ?, ?, 0)
  `).bind(
    crypto.randomUUID(),
    employee.id,
    email,
    otpHash,
    expiresAt
  ).run();

  try {
    await sendLoginOtpEmail(env, email, otp);
  } catch (error) {
    console.error("OTP email delivery failed:", {
      code: error?.code || null,
      name: error?.name || null,
      message: error?.message || String(error)
    });
    await env.DB.prepare(`
      UPDATE employee_auth_otps
      SET consumed_at = ?
      WHERE employee_id = ?
        AND otp_hash = ?
        AND consumed_at IS NULL
    `).bind(now.toISOString(), employee.id, otpHash).run();

    return json({ error: "We could not send your login code. Please try again shortly." }, 502);
  }

  return json({
    ok: true,
    message: "If this email belongs to an active employee, a login code has been sent."
  });
}

export async function verifyLoginOtp(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Enter your email address and six-digit code." }, 400);
  }

  const email = String(body?.email || "").trim().toLowerCase();
  const otp = String(body?.otp || "").trim();

  if (!validEmail(email) || !/^\d{6}$/.test(otp)) {
    return json({ error: "Enter your email address and six-digit code." }, 400);
  }

  const employee = await env.DB.prepare(`
    SELECT id, email, full_name, department, employment_type, system_role
    FROM employees
    WHERE lower(email) = ?
      AND employment_status = 'active'
    LIMIT 1
  `).bind(email).first();

  if (!employee) {
    return json({ error: "The code is invalid or has expired." }, 401);
  }

  const record = await env.DB.prepare(`
    SELECT id, otp_hash, expires_at, attempts
    FROM employee_auth_otps
    WHERE employee_id = ?
      AND consumed_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1
  `).bind(employee.id).first();

  if (!record ||
      record.attempts >= OTP_MAX_ATTEMPTS ||
      Date.parse(record.expires_at) <= Date.now()) {
    return json({ error: "The code is invalid or has expired." }, 401);
  }

  const suppliedHash = await sha256(`${employee.id}:${otp}`);

  if (suppliedHash !== record.otp_hash) {
    await env.DB.prepare(`
      UPDATE employee_auth_otps
      SET attempts = attempts + 1,
          consumed_at = CASE
            WHEN attempts + 1 >= ? THEN ?
            ELSE consumed_at
          END
      WHERE id = ?
        AND consumed_at IS NULL
    `).bind(
      OTP_MAX_ATTEMPTS,
      new Date().toISOString(),
      record.id
    ).run();

    return json({ error: "The code is invalid or has expired." }, 401);
  }

  const now = new Date();
  const sessionToken = randomToken();
  const tokenHash = await sha256(sessionToken);
  const sessionExpires = new Date(
    now.getTime() + SESSION_LIFETIME_DAYS * 86400000
  ).toISOString();

  const statements = [
    env.DB.prepare(`
      UPDATE employee_auth_otps
      SET consumed_at = ?
      WHERE id = ?
        AND consumed_at IS NULL
        AND attempts < ?
    `).bind(now.toISOString(), record.id, OTP_MAX_ATTEMPTS),

    env.DB.prepare(`
      INSERT INTO employee_sessions (
        id, employee_id, session_token_hash, expires_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?)
    `).bind(
      crypto.randomUUID(),
      employee.id,
      tokenHash,
      sessionExpires,
      now.toISOString()
    )
  ];

  await env.DB.batch(statements);

  return json({
    ok: true,
    employee: {
      id: employee.id,
      name: employee.full_name,
      email: employee.email,
      department: employee.department,
      employmentType: employee.employment_type,
      role: employee.system_role
    }
  }, 200, {
    "set-cookie": cookieHeader(sessionToken, SESSION_LIFETIME_DAYS * 86400)
  });
}

export async function getCurrentEmployee(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;

  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(`
    SELECT
      s.id AS session_id,
      e.id,
      e.email,
      e.full_name,
      e.department,
      e.employment_type,
      e.system_role
    FROM employee_sessions s
    JOIN employees e ON e.id = s.employee_id
    WHERE s.session_token_hash = ?
      AND s.revoked_at IS NULL
      AND s.expires_at > ?
      AND e.employment_status = 'active'
    LIMIT 1
  `).bind(tokenHash, new Date().toISOString()).first();

  if (!row) return null;

  await env.DB.prepare(`
    UPDATE employee_sessions
    SET last_seen_at = ?
    WHERE id = ?
  `).bind(new Date().toISOString(), row.session_id).run();

  return {
    id: row.id,
    email: row.email,
    name: row.full_name,
    department: row.department,
    employmentType: row.employment_type,
    role: row.system_role
  };
}

export async function logoutEmployee(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (token) {
    const tokenHash = await sha256(token);
    await env.DB.prepare(`
      UPDATE employee_sessions
      SET revoked_at = ?
      WHERE session_token_hash = ?
        AND revoked_at IS NULL
    `).bind(new Date().toISOString(), tokenHash).run();
  }

  return json({ ok: true }, 200, {
    "set-cookie": clearCookieHeader()
  });
}
