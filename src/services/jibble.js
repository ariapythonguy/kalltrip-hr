const TOKEN_URL = "https://identity.prod.jibble.io/connect/token";
const PEOPLE_URL = "https://workspace.prod.jibble.io/v1/People";

async function getAccessToken(env) {
  if (!env.JIBBLE_CLIENT_ID || !env.JIBBLE_CLIENT_SECRET) {
    throw new Error("Jibble credentials are not configured as Worker secrets.");
  }

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: env.JIBBLE_CLIENT_ID,
    client_secret: env.JIBBLE_CLIENT_SECRET
  });

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "accept": "application/json",
      "content-type": "application/x-www-form-urlencoded"
    },
    body
  });

  if (!response.ok) {
    throw new Error(`Jibble token endpoint returned HTTP ${response.status}.`);
  }

  const data = await response.json();
  if (!data.access_token) throw new Error("Jibble token response did not contain an access token.");
  return data.access_token;
}

export async function jibbleConnectivityCheck(env) {
  const token = await getAccessToken(env);
  const peopleUrl = new URL(PEOPLE_URL);
  peopleUrl.searchParams.set("$select", "id,email,code,fullName");
  peopleUrl.searchParams.set("$top", "3");
  peopleUrl.searchParams.set("$count", "true");

  const response = await fetch(peopleUrl, {
    headers: {
      "accept": "application/json",
      "authorization": `Bearer ${token}`
    }
  });

  if (!response.ok) {
    throw new Error(`Jibble People endpoint returned HTTP ${response.status}.`);
  }

  const data = await response.json();
  const people = Array.isArray(data.value) ? data.value : [];

  return {
    authentication: "successful",
    peopleEndpoint: "successful",
    sampleCount: people.length,
    totalCount: data["@odata.count"] ?? null,
    sample: people.map(person => ({
      id: person.id ?? null,
      fullName: person.fullName ?? null,
      email: person.email ?? null,
      code: person.code ?? null
    }))
  };
}
