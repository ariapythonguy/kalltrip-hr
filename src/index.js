import { jibbleConnectivityCheck } from "./services/jibble.js";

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
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return json({
        application: "Kall Trip HR",
        status: "running",
        checkpoint: "A",
        note: "Initial foundation only. No employee records are stored yet."
      });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ status: "ok", app: "kalltrip-hr" });
    }

    if (request.method === "GET" && url.pathname === "/_admin/jibble-check") {
      const expected = env.HR_DIAGNOSTIC_TOKEN;
      const supplied = request.headers.get("authorization") || "";
      const bearer = supplied.startsWith("Bearer ") ? supplied.slice(7) : "";

      if (!expected || !safeEqual(bearer, expected)) {
        return json({ error: "Unauthorized" }, 401);
      }

      try {
        const result = await jibbleConnectivityCheck(env);
        return json({ ok: true, jibble: result });
      } catch (error) {
        // Do not return tokens, secrets, or raw upstream response bodies.
        console.error("Jibble connectivity check failed:", error?.message || "Unknown error");
        return json({
          ok: false,
          error: "Jibble connectivity test failed. Check Worker logs for the diagnostic message."
        }, 502);
      }
    }

    return json({ error: "Not found" }, 404);
  }
};
