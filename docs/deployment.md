# Deployment

[← Back to the README](../README.md)


The app deploys as three separate pieces, and three optional ones. Nothing in the repository is tied to a particular provider.

| Piece | What it needs from a host |
|-------|---------------------------|
| **Database** | A hosted MongoDB cluster |
| **Server** (repository root) | A host that runs a long-lived Node.js process and accepts WebSocket connections. Serverless function platforms do not qualify: the socket connection has to stay open. |
| **Client** (`client/`) | Any static file host, served over `https` (notifications and calls need it) |
| *File storage* (optional) | A private bucket with an S3-compatible API. Without it the app has no file sharing, and hides it. |
| *A relay for calls* (optional) | A TURN service. Without it calls still work between networks that allow a direct path, and fail between those that do not — many mobile and office networks. |
| *Notifications* (optional) | Nothing to host: a key pair you generate yourself. Without it there are no notifications, and nobody can be called while their app is closed. |

## Order

1. **Database.** Create the cluster and a database user with read and write access to one database only. Allow connections from the server's host. If that host has no fixed outbound address you will have to allow all addresses, which leaves the database password as the only protection — use a long random one.
2. **Server.** Deploy it and note its public `https://` URL. `FRONTEND_URL` can be left empty for now.
3. **Client.** Build it with `VITE_BACKEND_URL` set to the server's URL, publish it, and note its public URL.
4. **Back to the server.** Set `FRONTEND_URL` to the client's URL and restart. Until this is done the client stays on "Waking the server…", because the server refuses its origin.
5. **The optional pieces,** in any order and at any time — each is a few settings on the server and a restart; the client finds out what the server offers when it connects. See [Optional services](#optional-services).

## Server settings

| Setting | Value |
|---------|-------|
| Root directory | the repository root |
| Install command | `pnpm install --frozen-lockfile` |
| Start command | `pnpm start` |
| Health check path | `/health` |
| Instances | **1** — see [Known limitations](../README.md#known-limitations) |
| `MONGO_CONNECTION` | the cluster's connection string, ending in the database name |
| `FRONTEND_URL` | the client's origin, e.g. `https://chat.example.com` |
| `DEMO_BOT` | `true` |
| `MESSAGE_TTL_HOURS` | `24` |
| `TRUSTED_PROXY_HOPS` | the number of proxies your host puts in front of the server — see [Environment variables](configuration.md#environment-variables) |
| `PORT` | leave unset; hosts provide it |

These are the values of the public demo. For a private copy, see [Run your own private copy](private-deployment.md).

When the host replaces the process (a new deployment), the server is sent a stop signal: it first tells anyone whose phone is showing "Incoming call" that the call was missed, for up to ten seconds, and then exits. Everything else it holds in memory — who is online, calls under way — is rebuilt by the clients reconnecting.

## Client settings

| Setting | Value |
|---------|-------|
| Root directory | `client` |
| Install command | `pnpm install --frozen-lockfile` |
| Build command | `pnpm build` |
| Publish directory | `client/dist` (`dist` if the root directory is already `client`) |
| `VITE_BACKEND_URL` | the server's `https://` URL. It is compiled into the build, so changing it means rebuilding. |

The client has no routes of its own, so no rewrite or fallback rules are needed. Both packages pin their pnpm version in `package.json` (`packageManager`); check how your host picks that up.

## Worked example: Atlas, Render and Vercel

This is the combination the live demo runs on, all on free tiers. The notes below were checked against each provider's documentation in November 2026; dashboards and free-tier terms change, so treat the provider docs as the authority.

**1. MongoDB Atlas — the database.** Create a cluster, a database user limited to read and write on one database, and copy the connection string, ending it with the database name. Leave the IP access list for step 2.

**2. Render — the server**, as a *Web Service* from this repository.

| Field | Value |
|-------|-------|
| Language | Node |
| Root Directory | leave empty (the repository root) |
| Build Command | `pnpm install --frozen-lockfile` |
| Start Command | `pnpm start` |
| Health check path (under Advanced) | `/health` |
| Environment variables | `MONGO_CONNECTION`, `DEMO_BOT=true`, `MESSAGE_TTL_HOURS=24`, `TRUSTED_PROXY_HOPS` (found with `PROXY_CHECK`, see [Environment variables](configuration.md#environment-variables)); `FRONTEND_URL` after step 3; later, those of the [optional services](#optional-services) |

- **Node version.** Render picks it from `engines` in `package.json`, which here allows only 24, so it runs the newest Node 24. (An open-ended range would resolve to whatever Node is newest, which this project is not tested on.)
- **Database access.** A Render service calls out from a shared range of addresses for its region, listed under the service's **Connect → Outbound** tab. Add those ranges to the Atlas project's IP access list instead of allowing every address.
- **Sleeping.** A free web service is stopped after 15 minutes without inbound traffic and takes about a minute to start again on the next request. An open chat tab keeps it awake; the client's "Waking the server…" notice covers the wait for the first visitor. Free services share a monthly allowance of instance hours per workspace.
- **Optional:** under **Build Filters**, ignore `client/**`, `docs/**` and `README.md`, so that a change to the client alone does not restart the server and disconnect everyone.

**3. Vercel — the client**, as a project from the same repository.

| Field | Value |
|-------|-------|
| Root Directory | `client` |
| Framework Preset | Vite (detected) |
| Build Command / Output Directory | the defaults: `pnpm build` and `dist` |
| Environment variables | `VITE_BACKEND_URL` = the Render service's `https://` URL, and `ENABLE_EXPERIMENTAL_COREPACK` = `1` |

- **pnpm version.** Vercel chooses a pnpm version from the lockfile's format, which here would be an older major than the one this project pins. With `ENABLE_EXPERIMENTAL_COREPACK=1` it uses the version named in `package.json` instead.
- **Node version.** Taken from `engines` in `client/package.json`: the newest Node 24.
- **Preview deployments** get their own URLs, which are not in the server's `FRONTEND_URL`, so a preview build loads but cannot connect. Only the production domain is allowed.

**4. Back on Render,** set `FRONTEND_URL` to the Vercel production URL (for example `https://your-project.vercel.app`) and let the service restart.

**5. Cloudflare — files and calls**, both within its free allowances for a deployment of this size: an R2 bucket with its CORS rule and an access token of the *Object Read & Write* kind scoped to that bucket, and a Realtime TURN key. Enter their values as environment variables on Render as described under [Optional services](#optional-services), together with the notification key pair, which needs no provider at all.

## Optional services

Each is switched on by its settings alone (described under [Environment variables](configuration.md#environment-variables)); a deployment without them simply does not offer the feature. The secrets involved — a bucket key, a relay token, a private key — are entered on the server's host and nowhere else: none is ever sent to a client or written to a log.

**File storage — a private bucket.** Any S3-compatible service; the demo uses Cloudflare R2.

1. Create a bucket and leave it **private**: files are only ever reached through addresses the server signs, each good for minutes.
2. Give it a CORS rule that allows `PUT` and `GET` from the client's origin, with the `Content-Type` and `Range` request headers (the browser uploads and fetches directly; `Range` is what seeking in a video uses).
3. Create an access key limited to reading, writing and deleting objects **in that bucket only**.
4. Optionally add a lifecycle rule that deletes objects somewhat older than `MESSAGE_TTL_HOURS`, as a backstop for the server's own hourly sweep.
5. On the server set `FILE_STORAGE=s3`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and, for anything but AWS, `S3_ENDPOINT` (for R2: the account's S3 API endpoint — signed addresses work only on that domain, not on a public or custom one). Set the `UPLOAD_MAX_…` limits to what the bucket's allowance can bear.

**A relay for calls — a TURN key.** The server asks the provider for short-lived credentials once per call and hands them to the call's two devices; the key itself stays on the server. Only Cloudflare Realtime's TURN service is supported as it stands: create a TURN key in its dashboard and set `TURN_KEY_ID` and `TURN_API_TOKEN`. To see that the relay is used, call between a computer on Wi-Fi and a phone on mobile data.

**Notifications — a key pair.** Run `pnpm exec web-push generate-vapid-keys` in the repository root, once, and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (an `https:` address that says whose server this is). Nothing needs to be set on the client: it reads the public key from the server. Keep the pair — replacing it silently ends every subscription — and use a different pair for each deployment.

## After deploying

- `https://<server>/health` answers `{ "status": "ok", "db": "up" }`.
- The client loads, shows `demo-bot` after you join, and the bot answers.
- Two browsers under different names can exchange messages.
- `https://<server>/config` shows what is switched on: `push: true` with notifications configured. After logging in with an account, an attach button in the message box that can be used means file storage is on. Nothing shows whether the relay for calls is configured — the call buttons are there either way; a call between a computer on Wi-Fi and a phone on mobile data is the test.
