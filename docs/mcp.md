# Inventory MCP (`/api/mcp`)

The MCP endpoint acts as the inventory user who calls it. There is no shared
API key and no fixed company.

## How a call is authorized

1. The client sends `Authorization: Bearer <Firebase ID token>`, obtained by
   signing in to the invntori Firebase project as that user (the same sign-in
   the web and iOS apps use). Anything else, including the old `x-api-key`
   header, gets `401`.
2. The token is verified with the Firebase Admin SDK, with revocation
   checking. Expired, forged or revoked tokens get `401`.
3. The caller's employee record is looked up by uid: first in the company
   named by `userCompanyIndex/{uid}`, otherwise with a collection-group query
   on `Employees.uid`. The index entry is only a hint; the company is the one
   whose `Employees` document actually belongs to that uid. The
   collection-group query runs on every call, so records in more than one
   company get `403` even when the index names one of them. No record or an
   inactive record also gets `403`.
4. `isAdmin`, `isManager` and `managePermissions` come from that record, read
   the same way iOS reads them, and feed `can()` in `src/lib/permissions.ts`.
   `tools/list` only returns tools the caller can use; `tools/call` checks
   again and refuses anything else before touching Firestore.
5. Only after steps 1–4 does the handler use the server's Admin credentials,
   always scoped to `companies/{caller's company}` (and
   `fieldroutes/{caller's company}`). Actor fields such as `createdByUID`
   always come from the verified token, never from tool arguments.
6. FieldRoutes backfill and reference sync call the existing Cloud Functions
   with the caller's own ID token, so those functions apply their own checks.

If the Admin SDK has no credentials, any call that presents a token gets
`503`. That includes Vercel with only the `NEXT_PUBLIC_FIREBASE_*` variables
set: a project ID alone is not enough, because token revocation checks need a
service account. A malformed key, or a key Google rejects, also gets `503`.
The endpoint never falls back to an open mode.

Server env (see `.env.local.example`): `FIREBASE_SERVICE_ACCOUNT_KEY`
(base64 service-account JSON; required everywhere except GCP runtimes that
provide Application Default Credentials: `GOOGLE_APPLICATION_CREDENTIALS`,
Cloud Run, Cloud Functions or App Engine) and optionally
`FIREBASE_FUNCTIONS_REGION`.

## Why `invntori-api` is not in this repo

The standalone `invntori-api` project (REST API plus a stdio MCP server) uses a
service account with a shared `X-API-Key` for REST, and its MCP tools take a
`companyId` argument that falls back to `DEFAULT_COMPANY_ID`. Nothing ties a call
to an inventory user, so any holder of the key or the MCP process can read and
write any company with full access. Bringing it in would add a second public
MCP with weaker rules than this one, so it stays out. The tools it offered are
covered here with per-user permissions. We recommend retiring it.
