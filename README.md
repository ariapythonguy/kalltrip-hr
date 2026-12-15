# Kall Trip HR

Cloudflare Worker + D1 foundation for Kall Trip Private Limited's HR, attendance, leave and payroll calculation system.

## Checkpoint A scope

- Worker health endpoint.
- D1 binding and initial schema.
- Protected, read-only Jibble API connectivity test.
- No attendance import, leave calculation, payroll calculation, or production employee data writes yet.

## Before first deployment

1. Create a Cloudflare D1 database named `kalltrip-hr-db`.
2. Copy its database ID into `wrangler.jsonc`, replacing `REPLACE_WITH_CLOUDFLARE_D1_DATABASE_ID`.
3. Add these Worker secrets in Cloudflare:
   - `JIBBLE_CLIENT_ID`
   - `JIBBLE_CLIENT_SECRET`
   - `HR_DIAGNOSTIC_TOKEN` (a long, randomly generated secret used to protect the temporary diagnostic route)
4. Keep the Cloudflare Git integration deploy command as `npx wrangler deploy`.
5. Commit and push the project files. Cloudflare should deploy automatically.

## D1 setup

Create the database in Cloudflare Dashboard → Storage & databases → D1 → Create database.

After the first successful Worker deployment, apply the schema from a terminal with Wrangler:

```bash
npx wrangler d1 migrations apply kalltrip-hr-db --remote
```

Alternatively, use the Cloudflare D1 console to run `migrations/0001_initial_schema.sql`.

## Jibble connectivity test

After deployment and after setting all three Worker secrets, call:

```text
GET https://YOUR-WORKER-URL.workers.dev/_admin/jibble-check
Authorization: Bearer YOUR_HR_DIAGNOSTIC_TOKEN
```

The route obtains an OAuth client-credentials token and reads at most three People records. It does not write those records to D1.

Do not share the diagnostic token or Jibble credentials in GitHub, screenshots, or chat. The diagnostic route is temporary and should be removed or disabled after Checkpoint A.

## Notes

- `src/index.js` is the Worker entry point configured by `wrangler.jsonc`; a root-level `worker.js` is not required.
- The Jibble API may return access errors depending on the API credential's permissions or account plan. The test result will establish what is available in this Jibble organization.
- The initial schema is a starting foundation, not the final HR data model. Policy rules will be versioned and configurable as the system is developed.
