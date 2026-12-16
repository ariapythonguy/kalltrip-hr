
import {
  jibbleConnectivityCheck,
  jibbleTimeEntriesCheck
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

    if (request.method === "GET" &&
        url.pathname.startsWith("/_admin/")) {

      if (!authorized(request, env)) {
        return json({ error: "Unauthorized" }, 401);
      }

      try {
        if (url.pathname === "/_admin/jibble-check") {
          return json({
            ok: true,
            jibble: await jibbleConnectivityCheck(env)
          });
        }

        if (url.pathname === "/_admin/jibble-time-check") {
          const date = url.searchParams.get("date");

          if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            return json({
              error: "Supply date=YYYY-MM-DD"
            }, 400);
          }

          return json({
            ok: true,
            jibble: await jibbleTimeEntriesCheck(env, date)
          });
        }
      } catch (error) {
        console.error("Jibble diagnostic failed:", error?.message || "Unknown error");
        return json({
          ok: false,
          error: "Jibble request failed. Check Worker logs."
        }, 502);
      }
    }

    return json({ error: "Not found" }, 404);
  }
};
