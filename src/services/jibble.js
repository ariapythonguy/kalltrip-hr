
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
  if (!data.access_token) throw new Error("Access token missing");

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
  const token = await getAccessToken(env);

  const url = new URL(ENTRIES_URL);
  url.searchParams.set("$filter", `belongsToDate eq ${date}`);
  url.searchParams.set("$orderby", "time asc");
  url.searchParams.set("$top", "20");
  url.searchParams.set("$count", "true");
  url.searchParams.set(
    "$select",
    "id,type,time,localTime,belongsToDate,personId,status"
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

export async function fetchJibbleTimeEntries(env, startDate, endDate) {
  const token = await getAccessToken(env);

  // Use an exclusive end date for the OData date-range filter.
  const exclusiveEnd = new Date(`${endDate}T00:00:00Z`);
  exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
  const endExclusiveDate = exclusiveEnd.toISOString().slice(0, 10);

  const pageSize = 100;
  const maxPages = 100;
  let skip = 0;
  let allEntries = [];

  for (let page = 0; page < maxPages; page++) {
    const url = new URL(ENTRIES_URL);

    url.searchParams.set(
      "$filter",
      `(belongsToDate ge ${startDate} and belongsToDate lt ${endExclusiveDate} and status ne 'Archived')`
    );
    url.searchParams.set("$orderby", "time asc");
    url.searchParams.set("$skip", String(skip));
    url.searchParams.set("$top", String(pageSize));
    url.searchParams.set("$count", "true");
    url.searchParams.set(
      "$select",
      "id,type,time,localTime,belongsToDate,personId,projectId,activityId,locationId,note,coordinates,address,status"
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

    if (!Array.isArray(data.value)) {
      throw new Error("Unexpected Jibble response: missing value array");
    }

    allEntries.push(...data.value);

    if (data.value.length < pageSize) {
      return {
        entries: allEntries,
        pagesFetched: page + 1,
        reportedTotal: data["@odata.count"] ?? null
      };
    }

    skip += pageSize;
  }

  throw new Error(
    "Import exceeded the 10,000-entry safety limit. Use a shorter date range."
  );
}
//added by chatgpt-function only reads Jibble
export async function fetchJibblePeople(env) {
  const token = await getAccessToken(env);

  const url = new URL(PEOPLE_URL);
  url.searchParams.set(
    "$select",
    "id,email,code,fullName"
  );
  url.searchParams.set("$top", "100");
  url.searchParams.set("$count", "true");

  const response = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json"
    }
  });

  if (!response.ok) {
    throw new Error(`People endpoint HTTP ${response.status}`);
  }

  const data = await response.json();

  if (!Array.isArray(data.value)) {
    throw new Error("Unexpected Jibble People response");
  }

  return {
    totalCount: data["@odata.count"] ?? data.value.length,
    people: data.value.map(person => ({
      id: person.id ?? null,
      fullName: person.fullName ?? null,
      email: person.email ?? null,
      code: person.code ?? null
    }))
  };
}
//====================================================
// Read-only diagnostic: inspect Jibble API metadata for
// holiday, calendar and time-off resources.

export async function inspectJibbleHolidayMetadata(env) {
  const token = await getAccessToken(env);

  const hosts = [
    {
      host: "https://workspace.prod.jibble.io",
      entities: ["Calendar", "CalendarDay", "CalendarImportSource"]
    },
    {
      host: "https://time-tracking.prod.jibble.io",
      entities: [
        "TimeOffInterval",
        "TimeOffApproval",
        "TimeOffPolicy",
        "LeaveBalance",
        "TimeOffOverview"
      ]
    }
  ];

  const results = [];

  for (const item of hosts) {
    try {
      const response = await fetch(`${item.host}/v1/$metadata`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/xml, text/xml"
        }
      });

      const body = await response.text();

      if (!response.ok) {
        results.push({
          host: item.host,
          httpStatus: response.status,
          accessible: false
        });
        continue;
      }

      const entitySets = [
        ...body.matchAll(
          /<EntitySet\b[^>]*\bName="([^"]+)"[^>]*\bEntityType="([^"]+)"/g
        )
      ].map(match => ({
        name: match[1],
        entityType: match[2]
      }));

      const entityDetails = [];

      for (const entity of item.entities) {
        const regex = new RegExp(
          `<EntityType\\b[^>]*\\bName="${entity}"[^>]*>([\\s\\S]*?)<\\/EntityType>`
        );

        const match = body.match(regex);

        if (match) {
          const properties = [
            ...match[1].matchAll(
              /<Property\b[^>]*\bName="([^"]+)"[^>]*\bType="([^"]+)"[^>]*\/?>/g
            )
          ].map(property => ({
            name: property[1],
            type: property[2]
          }));

          const navigationProperties = [
            ...match[1].matchAll(
              /<NavigationProperty\b[^>]*\bName="([^"]+)"[^>]*\bType="([^"]+)"/g
            )
          ].map(property => ({
            name: property[1],
            type: property[2]
          }));

          entityDetails.push({
            entity,
            properties,
            navigationProperties
          });
        }
      }

      results.push({
        host: item.host,
        httpStatus: response.status,
        accessible: true,
        entitySets,
        entityDetails
      });

    } catch (error) {
      results.push({
        host: item.host,
        accessible: false,
        error: String(error?.message || "Request failed")
      });
    }
  }

  return {
    diagnostic: "jibble_holiday_metadata_details",
    readOnly: true,
    results
  };
}
// new code to get api calendar details 1612-2026
export async function inspectJibbleHolidayCalendar(env) {
  const token = await getAccessToken(env);
  const base = "https://workspace.prod.jibble.io/v1";

  async function getResource(path) {
    const response = await fetch(`${base}/${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json"
      }
    });

    const body = await response.text();

    if (!response.ok) {
      return {
        ok: false,
        httpStatus: response.status,
        body: body.slice(0, 3000)
      };
    }

    try {
      return {
        ok: true,
        data: JSON.parse(body)
      };
    } catch {
      return {
        ok: true,
        raw: body.slice(0, 3000)
      };
    }
  }

  const calendars = await getResource(
    "Calendars?$filter=name%20eq%20%27KT_Holidays_2027%27"
  );

  if (!calendars.ok) {
    return {
      diagnostic: "holiday_calendar_preview",
      calendars
    };
  }

  const calendarList = calendars.data?.value || [];
  const calendarResults = [];

  for (const calendar of calendarList) {
    const days = await getResource(
      `CalendarDays?$filter=calendarId%20eq%20${calendar.id}`
    );

    calendarResults.push({
      calendar,
      days
    });
  }

  return {
    diagnostic: "holiday_calendar_preview",
    readOnly: true,
    calendarsFound: calendarList.length,
    results: calendarResults
  };
}


// Read-only diagnostic: verify holiday-calendar assignments
// and inspect Jibble time-off records.
export async function inspectJibbleCalendarAndLeave(env) {
  const token = await getAccessToken(env);

  const calendarId = "2a57b5bf-57e0-4036-a7dd-5d9b1522ae55";

  async function getPreview(url, label) {
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json"
        }
      });

      const body = await response.text();
      let data;

      try {
        data = JSON.parse(body);
      } catch {
        data = { responseText: body.slice(0, 3000) };
      }

      return {
        label,
        httpStatus: response.status,
        ok: response.ok,
        data
      };
    } catch (error) {
      return {
        label,
        ok: false,
        error: String(error?.message || "Request failed")
      };
    }
  }

  // Check the calendar and its assigned people.
  const calendarUrl =
    `https://workspace.prod.jibble.io/v1/Calendars(${calendarId})?$expand=people`;

  // Retrieve time-off records with employee and approval details.
  // Initially retrieve up to 100 records without a date filter.
  // This avoids assuming an OData date-filter format.
  const leaveUrl =
    "https://time-tracking.prod.jibble.io/v1/TimeOffIntervals" +
    "?$expand=person,approvals&$orderby=startDate%20asc&$top=100";

  const [calendarAssignment, timeOffRecords] = await Promise.all([
    getPreview(calendarUrl, "calendar_assignment"),
    getPreview(leaveUrl, "time_off_records")
  ]);

  return {
    diagnostic: "jibble_calendar_assignment_and_leave",
    readOnly: true,
    calendarAssignment,
    timeOffRecords
  };
}
