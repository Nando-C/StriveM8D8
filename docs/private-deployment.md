# Run your own private copy

[← Back to the README](../README.md)

This builds on the general [deployment guide](deployment.md); the settings themselves are described in [Configuration and scripts](configuration.md).


The same code runs as something quite different from the public demo: a chat for a family or a group of friends, where nobody gets in without an invitation, nothing expires, and nothing about its members is public. It is a second deployment — its own database, server and client (and its own bucket and key pair, if used) — with different settings:

| Setting | Public demo | Private copy | What it changes |
|---------|-------------|--------------|-----------------|
| `GUESTS` | unset (guests allowed) | `false` | Whether a name alone gets you in. Off, `GET /online-users` answers `404`. |
| `SIGNUP_MODE` | `open` | `invite` | Who may create an account. |
| `ADMIN_USERNAMES` | unset | the owner's username | Names only the owner can register; an administrator creates invitations and sees how full storage is. |
| `SIGNUP_BOOTSTRAP_CODE` | unset | a long random secret, **removed again after first use** | Registers the names above as administrators. |
| `MEMBER_DIRECTORY` | `online` | `all` | Whether accounts see every other account, or only who is connected — without it you could never write to someone who is not online at that moment. |
| `DEMO_BOT` | `true` | unset | The always-online bot. |
| `MESSAGE_TTL_HOURS` | `24` | `0` | `0` means nothing expires. (Unset is not the same thing: it leaves whatever expiry the database already has for messages. Set `0`.) |
| `UPLOAD_MAX_FILE_MB`, `UPLOAD_MAX_USER_MB_PER_DAY` | `25`, `200` | to taste, e.g. `200`, `2000` | How much one person may send. |
| `UPLOAD_MAX_ADDRESS_MB_PER_DAY` | four times the per-account figure | `0` | The limit per client address — off for a household that shares one. |
| `UPLOAD_MAX_TOTAL_MB` | `2000` | a little under the bucket's allowance | When uploads stop for everyone. |
| `VAPID_…`, `TURN_…`, `S3_…` | set | set, **with values of its own** | Never share a key pair, a bucket or a database between two deployments. |

**Getting the first people in.**

1. Set `ADMIN_USERNAMES` to the name you want and `SIGNUP_BOOTSTRAP_CODE` to a secret, and restart the server.
2. Open the client at `/?bootstrap=<the secret>` and create your account under that name. The code is taken from the link and removed from the address bar. Write down the recovery code you are shown: it is the only way back in if you forget the password.
3. Remove `SIGNUP_BOOTSTRAP_CODE` from the server again. Your account stays an administrator; the name can no longer be registered by anyone.
4. In the account menu choose **Invite someone**. You get a link (`…/?invite=<code>`) that creates exactly one account and is valid for seven days; send it by whatever means you already have. Unused invitations can be listed and revoked there.

Nothing expires on a private copy, so what keeps storage in hand is people deleting their own messages, with their files (which anyone can do, on any deployment), and the storage ceiling: an administrator sees in the account menu how much of it is used.

**What free hosting cannot do, whatever the settings.** These are properties of the free tiers the demo runs on, checked in November 2026 — read the providers' current terms before relying on any of them:

- **The free database is small and has no backups** (512 MB on Atlas's free tier). For a copy whose history matters, export it regularly or pay for a tier with backups.
- **A free server sleeps when nobody is connected** and takes about a minute to wake. While it sleeps it cannot send a notification or ring anyone: the first message after a quiet spell is slow, and its notification follows once the sender's own visit has woken the server. An always-on instance removes this.
- **Free object storage and relay traffic have monthly allowances** (10 GB stored on R2; relay traffic counted per gigabyte on Cloudflare Realtime). `UPLOAD_MAX_TOTAL_MB` keeps the first within bounds; calls use the relay only when no direct path exists.
