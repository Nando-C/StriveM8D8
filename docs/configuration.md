# Configuration and scripts

[← Back to the README](../README.md)

Every setting the server and the client read, and every command the three packages offer.

## Environment variables

Server — `.env` in the repository root:

| Variable | Required | Description |
|----------|----------|-------------|
| `PORT` | No | Port to listen on. Defaults to `3001`. |
| `FRONTEND_URL` | For browser clients | Comma-separated list of origins allowed to connect. It must include the client's origin, e.g. `http://localhost:5173` (a trailing slash is fine). Requests with no `Origin` header (non-browser clients) are always allowed. If unset, no browser origin is allowed. |
| `DEMO_BOT` | No | Set to `true` to add the always-online [demo bot](protocol.md#demo-bot). Off by default. |
| `MESSAGE_TTL_HOURS` | No | A positive number makes MongoDB delete each message that many hours after it was sent, and each conversation that long after its last message; guest names lapse after the same time without a visit. `0` turns expiry off (guest names then lapse after 30 days). Left unset, the database's current expiry of messages and conversations is not touched — so a development machine pointed at a shared database cannot change it by accident. In everything else unset behaves as `0` does: guest names lapse after 30 days, files are given no expiry, and a notification waits at most a day. So set it explicitly on any deployment whose database expires messages — otherwise the messages would go and their files would stay. |
| `MONGO_CONNECTION` | Yes | MongoDB connection string, including the database name. If unset or unreachable the server still runs and answers its health check, but nobody can log in; for people already logged in, sending and history fail with a clear error. The connection is retried until it succeeds. A malformed connection string is reported once and not retried. |
| `SIGNUP_MODE` | No | Who may create an account: `open` (default), `invite` (only with an invitation from an administrator) or `closed`. An unrecognised value closes sign-up. |
| `GUESTS` | No | Set to `false` to require an account. By default a name alone is enough to get in. With guests off, `GET /online-users` answers `404`. |
| `ADMIN_USERNAMES` | No | Comma-separated names reserved for administrators. Nobody can take them as a guest or register them without `SIGNUP_BOOTSTRAP_CODE`. |
| `SIGNUP_BOOTSTRAP_CODE` | No | A secret, chosen by whoever runs the deployment, that registers the names in `ADMIN_USERNAMES` as administrators. While it is unset those names cannot be registered at all. To use it, open the client at `/?bootstrap=<the code>` and create the account there; the code is taken from the link and removed from the address bar afterwards. |
| `MEMBER_DIRECTORY` | No | `online` (default): people can start a chat with whoever is connected. `all`: accounts are also shown every other account, connected or not (up to 200) — for a private deployment, where otherwise you could never write to someone who is not online at that moment. Guests are never sent the list. |
| `TRUSTED_PROXY_HOPS` | When behind a proxy | How many proxies stand between the internet and the server (default `0`). Limits on sign-ups and wrong passwords are counted per client address; behind a hosting platform's proxy every visitor appears to come from the proxy unless this is set, and they would all share one limit. Too high a number lets a client forge its address. Not every host documents this: use `PROXY_CHECK` to find the value. |
| `PROXY_CHECK` | No | Set to `true` while setting up a host. It adds `GET /proxy-check`, which shows whoever asks how their own request arrived and which address each value of `TRUSTED_PROXY_HOPS` would take them for. Open it from a browser, compare with your real public address, set the hops that give it, and remove this setting again. |
| `FILE_STORAGE` | No | Unset: no file sharing, and the client hides it. `s3`: an S3-compatible bucket (the `S3_…` settings below). `local`: a folder on the server's disk, for development and tests only — a hosted server's disk does not last. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | With `FILE_STORAGE=s3` | The bucket and a key that can read, write and delete in it. `S3_ENDPOINT` is for services other than AWS (for Cloudflare R2, the account's S3 endpoint); `S3_REGION` defaults to `auto`. If the bucket or the key is missing, file sharing stays off. The bucket must be **private**, and needs a CORS rule that allows `PUT` and `GET` from the client's origin with the `Content-Type` and `Range` request headers. |
| `FILE_STORAGE_DIR` | No | With `FILE_STORAGE=local`: the folder (default `uploads`, git-ignored). |
| `UPLOAD_MAX_FILE_MB` | No | Largest single file. Default `25`. |
| `UPLOAD_MAX_USER_MB_PER_DAY` | No | How much one account may upload in 24 hours. Default `200`. |
| `UPLOAD_MAX_ADDRESS_MB_PER_DAY` | No | The same for everything from one client address. Default: four times the per-account figure. `0` switches it off — for a household behind one address. |
| `UPLOAD_MAX_TOTAL_MB` | No | How much may be stored in all; beyond it, uploads are refused for everyone until files expire or are deleted. Default `2000`. |
| `TURN_KEY_ID`, `TURN_API_TOKEN` | No | A Cloudflare Realtime TURN key, both halves. With it, the two parties of a call are handed short-lived relay credentials, made per call; the key itself never leaves the server. Without it calls are set up with STUN only, and fail between networks that allow no direct path (many mobile and corporate ones). |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | No | Push notifications (Web Push). A key pair of the deployment's own, as `pnpm exec web-push generate-vapid-keys` prints one, and an `https:` address that says whose it is (the repository's will do; not an email address). The server signs its pushes with the pair; the private key never leaves it, and the public one is served by `GET /config` for browsers to subscribe to. All three or none: without them — or with a value that cannot be read — there are no notifications, and the client offers none. Use a pair per deployment, and keep it: replacing it ends every existing subscription. |

Client — `client/.env`:

| Variable | Required | Description |
|----------|----------|-------------|
| `VITE_BACKEND_URL` | Yes | Address of the server, e.g. `http://localhost:3001`. It is built into the client at build time, so changing it means restarting the dev server or rebuilding. |

If the client stays on "Connecting…", the usual cause is that its origin is missing from the server's `FRONTEND_URL`.

## Scripts

Server (repository root):

| Command | What it does |
|---------|--------------|
| `pnpm dev` | Start the server with automatic reload on file changes |
| `pnpm start` | Start the server with plain `node` |
| `pnpm dev:all` | Start the server and the client dev server together |
| `pnpm test` | Run the server test suite |
| `pnpm lint` | Lint `src/`, `test/` and the test configuration with oxlint |
| `pnpm e2e` | Run the end-to-end browser suite (see below) |

Client (`client/`):

| Command | What it does |
|---------|--------------|
| `pnpm dev` | Start the Vite dev server |
| `pnpm build` | Type-check and build for production into `client/dist` |
| `pnpm preview` | Serve the production build locally |
| `pnpm test` | Run the client test suite |
| `pnpm lint` | Lint with oxlint |

End-to-end (`e2e/`, a third independent package):

```bash
pnpm --dir e2e install
pnpm --dir e2e exec playwright install chromium   # once: downloads the browser
pnpm e2e                                          # from the repository root
```

It needs the server's and the client's dependencies installed too, and ports 4100, 4101, 4110 and 4111 free. Nothing has to be running beforehand: the suite starts its own database, servers and client builds, and stops them afterwards. It takes about two minutes, most of it one test that has to send over a hundred messages at the rate the server allows. After a failure, `pnpm --dir e2e exec playwright show-report` opens the report with a trace of each failed test.
