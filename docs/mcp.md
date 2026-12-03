# Inventory MCP (`/api/mcp`)

The MCP endpoint acts as the inventory user who calls it. There is no shared
API key and no fixed company.

## Connecting a bot (OAuth)

1. In the bot (Claude, ChatGPT, Cursor, …) add a custom connector with the URL
   `https://www.invntori.app/api/mcp` and press Connect.
2. The bot opens `/oauth/authorize`: the Inventory login with a "Sign in to
   connect your bot" notice. The person signs in with their Inventory email
   and password.
3. They see "Connect your bot?" with their name and email, and press Allow
   (or Cancel, which tells the bot `access_denied` and issues nothing).
4. The browser returns to the bot, which now calls the MCP as that employee.
   It refreshes its access token on its own; the person does not sign in again.

## What `GET /api/mcp` returns

`GET` is not an SSE stream; it never has been. It answers with one of two
things, chosen by `wantsLandingPage` in `src/lib/mcp/landing.ts`:

- **A web page** (`text/html`) for people and link-preview crawlers: the
  Inventory connector page with the cube icon, the connector URL, the
  steps (add a custom connector, press Connect, sign in), and Open Graph and
  Twitter metadata whose image is `/icon-512.png`.
- **The JSON discovery document** (`application/json`) for everything else.

`Accept` alone is not enough (preview crawlers and many MCP clients both send
`*/*`), so the rules, in order, are: `Authorization`, `MCP-Protocol-Version`,
`MCP-Session-Id`, or an `Accept` containing `text/event-stream` always get JSON;
an `Accept` containing `text/html`, `Sec-Fetch-Dest: document|iframe`, or a
known link-preview crawler User-Agent get the page; everything else (`*/*`,
no `Accept`, `application/json`) gets JSON. Responses carry `Vary`.
`POST` and OAuth are unaffected.

## Icon

`serverInfo` on `initialize` (and the JSON discovery document) carries
`title`, `websiteUrl` and `icons` (MCP 2025-11-25 `Implementation`): the app
icon at `/icon.png` (1024x1024) and the same artwork at `/icon-512.png`, as
absolute URLs on the request's own origin. `/favicon.ico` is the same cube.
Whether a client shows `serverInfo.icons` is up to the client.

What the server implements (MCP authorization spec 2025-06-18 / 2025-11-25):

| Piece | Where |
| --- | --- |
| 401 + `WWW-Authenticate: Bearer resource_metadata=…, scope="mcp"` | `POST /api/mcp` |
| Protected resource metadata (RFC 9728) | `/.well-known/oauth-protected-resource/api/mcp` and `/.well-known/oauth-protected-resource` |
| Authorization server metadata (RFC 8414) | `/.well-known/oauth-authorization-server` |
| Dynamic client registration (RFC 7591) | `POST /api/oauth/register` |
| Authorization code + PKCE S256 only, `resource` (RFC 8707), `state`, `iss` | `GET /oauth/authorize` |
| Code exchange and refresh | `POST /api/oauth/token` |
| Revocation (RFC 7009) | `POST /api/oauth/revoke` |

Rules:

- Sign-in uses the Firebase client SDK on a separate in-memory app instance,
  so it never changes the app session in that browser. The server verifies
  the ID token (with revocation checking), requires the password to have been
  entered in the last 15 minutes, and applies the app's check: an Employees
  record for that uid that is not `isActive: false`.
- Codes live 5 minutes and work once; replaying one revokes what it issued.
- Access tokens live 1 hour and are bound to `/api/mcp`. Refresh tokens live
  30 days and rotate on every use; presenting a used one ends the connection.
- Every MCP call and refresh re-reads the employee record, so permission
  changes apply at once, and deactivation, a disabled Firebase account, or
  revoked Firebase sessions (`revokeRefreshTokens`, password change) end the
  connection.
- Codes, tokens and client secrets are stored only as HMAC-SHA256 hashes, and
  every stored record carries an HMAC seal checked on read. The key is derived
  from the service account private key, so nothing that can write Firestore
  can mint or alter a grant. Collections: `mcpOAuthClients`, `mcpOAuthCodes`,
  `mcpOAuthGrants`, `mcpOAuthAccessTokens`, `mcpOAuthRefreshTokens` (server
  only; clients should be denied in Firestore rules).
- The two Cloud Function tools get a short-lived Firebase ID token minted for
  the caller's uid; the bot's OAuth token is never forwarded.
- The Connect page cannot be framed and is not cached.

The OAuth server needs `FIREBASE_SERVICE_ACCOUNT_KEY`. Without it, discovery
still answers, but registration, token, the Connect page and OAuth tokens on
`/api/mcp` answer `503 server_not_configured`. Rotating the service account
key disconnects every bot; people connect again the same way.

## How a Firebase ID token call is authorized

1. The client sends `Authorization: Bearer <Firebase ID token>`, obtained by
   signing in to the invntori Firebase project as that user (the same sign-in
   the web and iOS apps use). Bearer tokens starting `invntori_at_` take the
   OAuth path above instead. Anything else, including the old `x-api-key`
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
