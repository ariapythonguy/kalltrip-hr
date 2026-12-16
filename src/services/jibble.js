
const TOKEN_URL = "https://identity.prod.jibble.io/connect/token";
const PEOPLE_URL = "https://workspace.prod.jibble.io/v1/People";
const ENTRIES_URL = "https://time-tracking.prod.jibble.io/v1/TimeEntries";

async function getAccessToken(env) {
  if (!env.JIBBLE_CLIENT_ID || !env.JIBBLE_CLIENT_SECRET) {
    throw new Error("Jibble credentials not configured");
  }

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: env.JIBBLE_CLIENT_ID,
    client_secret: env.JIBBLE_CLIENT_SECRET
  });

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "accept": "application/json"
    },
    body
  });

  if (!response.ok) {
    throw new Error(`Token endpoint HTTP ${response.status}`);
  }

  const data = await response.json();

  if (!data.access_token) {
    throw new Error("Access token missing");
  }

  return data.access_token;
}

export async function jibbleConnectivityCheck(env) {
  const token = await getAccessToken(env);

  const url = new URL(PEOPLE_URL);
  url.searchParams.set("$select", "id,email,code,fullName");
  url.searchParams.set("$top", "3");
  url.searchParams.set("$count", "true");

  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}` }
  });

  if (!response.ok) {
    throw new Error(`People endpoint HTTP ${response.status}`);
  }

  const data = await response.json();
  const people = Array.isArray(data.value) ? data.value : [];

  return {
    authentication: "successful",
    peopleEndpoint: "successful",
    sampleCount: people.length,
    totalCount: data["@odata.count"] ?? null,
    sample: people.map(p => ({
      id: p.id ?? null,
      fullName: p.fullName ?? null,
      email: p.email ?? null,
      code: p.code ?? null
    }))
  };
}

export async function jibbleTimeEntriesCheck(env, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("Date must be YYYY-MM-DD");
  }

  const token = await getAccessToken(env);

  const url = new URL(ENTRIES_URL);
  url.searchParams.set("$filter", `belongsToDate eq ${date}`);
  url.searchParams.set("$orderby", "time asc");
  url.searchParams.set("$top", "5");
  url.searchParams.set("$count", "true");
  url.searchParams.set(
    "$select",
    "id,type,time,localTime,belongsToDate,personId"
  );

  const response = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json"
    }
  });

  if (!response.ok) {
    throw new Error(`Time Entries endpoint HTTP ${response.status}`);
  }

  const data = await response.json();
  const entries = Array.isArray(data.value) ? data.value : [];

  return {
    endpoint: "successful",
    date,
    sampleCount: entries.length,
    totalCount: data["@odata.count"] ?? null,
    sample: entries
  };
}
