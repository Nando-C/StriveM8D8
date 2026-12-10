# Protocol reference

[← Back to the README](../README.md)


Connect with any Socket.IO v4 client, passing the protocol version in the handshake: `io(url, { auth: { protocol: 2 } })`. Any other version is refused with a `connect_error` whose `data` is `{ code: "protocol", protocol: 2 }`; the client in this repository then asks the user to reload. Browser clients must come from an origin listed in `FRONTEND_URL`.

People are identified by a permanent `userId`; usernames are labels. No event carries a socket id.

## Client → server

| Event | Payload | Reply |
|-------|---------|-------|
| `login` | one of the three forms below | `loggedin` or `loginError` |
| `sendmessage` | `{ conversationId, text, clientId, attachments?, replyTo? }` + acknowledgement callback | The acknowledgement (below) |
| `getHistory` | `{ conversationId, before? }` | `history` or `historyError` |
| `markRead` | `{ conversationId, upTo }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` |
| `deleteMessage` | `{ id }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — your own messages only |
| `react` | `{ id, emoji }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — then `reaction`, to you as to everyone else |
| `requestUpload` | `{ conversationId, name, type, size, width?, height?, durationMs?, placeholder? }` + acknowledgement callback | `{ ok: true, fileId, uploadUrl, headers, expiresInSeconds }` or `{ ok: false, message }` — accounts only |
| `cancelUpload` | `{ fileId }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — your own upload, before it is sent |
| `getFileUrl` | `{ fileId, download? }` + acknowledgement callback | `{ ok: true, url, expiresInSeconds }` or `{ ok: false, message }` |
| `getStorageUsage` | `{}` + acknowledgement callback | `{ ok: true, usedBytes, maxBytes, files }` or `{ ok: false, message }` — administrators only |
| `setStatus` | `{ status?, text?, clearAfterMinutes? }` + acknowledgement callback | `{ ok: true, status, statusText, statusClearAt }` or `{ ok: false, message }` |
| `setIdle` | `{ idle }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` |
| `setAttention` | `{ visible }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — see Notifications |
| `muteConversation` | `{ conversationId, mute, forMinutes? }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — see Notifications |
| `notifyAbout` | `{ conversationId, about }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — groups only; see Notifications |
| `push:subscribe` | `{ subscription }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — accounts only |
| `push:unsubscribe` | `{ endpoint }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` |
| `push:test` | `{}` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message, expired? }` — accounts only |
| `createGroup` | `{ name, userIds }` + acknowledgement callback | `{ ok: true, conversationId }` or `{ ok: false, message }` |
| `addMembers` | `{ conversationId, userIds }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` |
| `removeMember` | `{ conversationId, userId }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — the group's admin only |
| `leaveGroup` | `{ conversationId }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` |
| `renameGroup` | `{ conversationId, name }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` — the group's admin only |
| `call:invite` | `{ to, media }` + acknowledgement callback | `{ ok: true, callId, secret }` or `{ ok: false, message, reason? }` — see Calls |
| `call:accept` | `{ callId }` + acknowledgement callback | `{ ok: true, secret }` or `{ ok: false, message, reason? }` |
| `call:decline`, `call:cancel`, `call:end` | `{ callId }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message }` |
| `call:signal` | `{ callId, description }` or `{ callId, candidate }` + acknowledgement callback | `{ ok: true }` or `{ ok: false, message, reason? }` |
| `call:rejoin` | `{ callId, secret }` + acknowledgement callback | `{ ok: true, state, media, peerConnected }` or `{ ok: false, message }` |
| `call:config` | `{ callId }` + acknowledgement callback | `{ ok: true, iceServers }` or `{ ok: false, message }` |

`login` has three forms:

| Form | Payload | What happens |
|------|---------|--------------|
| Guest | `{ username, reservation? }` | A free name is reserved to this client: `loggedin` carries a `reservation` secret, once. A name already reserved needs that secret. An account's name is refused. |
| Account, with password | `{ username, password, deviceLabel?, sessionToken? }` | Creates a session for this device and returns it as `session` in `loggedin`. |
| Account, with a session | `{ session, sessionToken? }` | Logs in with a device session from an earlier sign-in or sign-up. `sessionToken` (from this device's previous `loggedin`) makes a reconnect replace its old connection rather than count as one more. |

Any form may also carry `visible: false`, from a page that is open behind something else: the connection then does not count as being looked at (see Notifications) until it says otherwise.

- `username`: 1–30 characters from `A–Z a–z 0–9 _ -`. A name is one name whatever its case: `Alice` and `alice` cannot both exist, and whoever holds it keeps the spelling they first chose, however they type it to log in.
- `password`: 8–128 characters, no other rules.
- A guest has one connection at a time: logging in again with the reservation replaces the old one. An account may have up to five.
- `conversationId`: for a one-to-one conversation, `dm:<userIdA>::<userIdB>` with the two ids in sorted order — both sides can build it, so no request is needed to open a chat. The conversation is created by its first message; the other person must exist but does not have to be online. An id is only a name: access is decided by the conversation's stored members.
- `text`: 1–2000 characters, not only whitespace.
- `clientId`: an id the client generates for each message (for example a UUID); 1–64 characters from `A–Z a–z 0–9 -`.
- `before`, `upTo`: a *position*, `{ ts, id }` — a message's `timestamp` and `id`. `before` asks for the page of history that ends just before it. `upTo` says how far the conversation has been read; it only ever moves forward, and never past the last message. The client in this repository sends it only while the conversation is really being read — the page visible, the window in front, the newest message on screen — and at most once a second. Reading also counts as having received. A message is recorded as *delivered* when a device acknowledges it, and when a login hands a device its conversation list.

- `status`: `online`, `away`, `dnd` or `invisible`. `text`: up to 80 characters, `""` to remove it. `clearAfterMinutes`: how long the text stays, from 1 minute to a week; `null` or absent keeps it until it is changed. Only what is given changes. The choice is stored with the identity, so it is the same after a reload and on every device.
- Failure messages of the smaller requests — `setStatus`: `Invalid status`, `A status message can be at most 80 characters`, `Status could not be saved`; `setIdle` and `setAttention`: `Invalid request`; `markRead`: `Invalid position`, `Unknown conversation`, `Could not be saved`; `deleteMessage`: `Unknown message`, `Could not be saved`; `react`: `Invalid reaction`, `Unknown message`, `Could not be saved`; and for all of them `Not logged in` and `Too many requests, slow down`.
- `replyTo`: the `id` of the message this one answers — something said (`kind: "text"`) in the same conversation, that the sender can read. The server keeps what the answer shows of it (who wrote it, its first 80 characters on one line, how many files it had) with the answer, and sends it as `replyTo` on the message. A first message to someone cannot answer anything.
- `react`: `emoji` is one of 👍 ❤️ 😂 😮 😢 🙏, or `null` (or absent) to take your reaction back. Each member has at most one reaction per message: another choice replaces the first. Only what was said can be reacted to, and only by a member who can read it. A reaction is not a message: it is not counted as unread and nobody is notified of it.
- `idle`: whether nobody is using this connection's page. The client in this repository sends `true` after five minutes without input and `false` at the next input. A user is shown as away only while *all* of their connections are idle, and only if what they chose is `online`.

### Groups

A group is a conversation with a name, an admin and up to 20 members; its id is `group:<uuid>`, given by the server. Sending, history, read positions and receipts work in it exactly as in a one-to-one conversation.

- `name`: 1–50 characters. `userIds`: the other people — each must exist (the demo bot counts, where it is on). Guests and accounts can both create and be in groups.
- Whoever creates a group is its **admin**: only they can rename it or remove someone. Any member can add people, and anyone can leave. When the admin leaves, the member who has been in the group longest takes over; when the last person leaves, the group and its messages are deleted. The bot is never the admin and never the last person.
- **Someone added later sees only what comes after they were added** — in history, in the unread count and in the list preview. Someone removed, or who left, loses access at once: they are sent `conversationRemoved`, and from then on the group is an `Unknown conversation` to them. Added again, they start afresh from that moment.
- Every change is recorded in the group as a message of `kind: "system"`, with no text and a `data` object for the client to put into words: `{ event: "created", actor, name, targets }`, `{ event: "added", actor, targets }`, `{ event: "removed", actor, target }`, `{ event: "left", actor }`, `{ event: "renamed", actor, name }` — `actor`, `target` and each of `targets` being `{ userId, username }` as they were at the time. These are not counted as unread.
- When membership or the name changes, each member is first sent `conversationUpdated` and then the system `message`. The exception is the people an `added` line is about: it is where they begin, so they are sent the group but not the line.
- Limits: 20 groups created per user (counted while its creator is still in it, and only against its creator: leaving one gives the place back), 200 groups per member — adding someone who is already in 200 is refused to whoever tries. The 20 holds exactly; the 200 is checked just before the change, so requests made at the same instant can pass it by a few.
- A person whose identity is removed (an account deleted, a guest name that lapsed) leaves every group they were in, as if they had left themselves.

Failure messages: `A group name must be 1 to 50 characters`, `Choose at least one other person`, `Unknown user`, `A group can have at most 20 members`, `Already in this group`, `Not in this group`, `Only the group admin can do that`, `To go yourself, leave the group`, `You have created 20 groups — leave one first`, `You are in too many groups`, `One of these people is in too many groups`, `The group changed in the meantime — try again`, `Unknown conversation`, `Not logged in`, `Could not be saved`, `Too many requests, slow down`.

`sendmessage` is always answered through its acknowledgement callback:

```js
{ ok: true, id, timestamp }     // saved; delivered now to whoever is connected, and waiting for whoever is not
{ ok: false, message }          // nothing was saved or delivered
```

Failure messages: `Invalid message`, `Not logged in`, `Unknown conversation` (it does not exist, or you are not in it — deliberately the same answer), `Unknown message` (what `replyTo` names is not a message said in that conversation that you can read, or has been deleted), `This person is no longer here`, `Message could not be saved`, `Too many requests, slow down`.

### Accounts

Each of these is answered through its acknowledgement callback, with `{ ok: true, … }` or `{ ok: false, message }`. A failure may also carry `retryable: true` (the server could not check right now) or `retryAfterMs` (too many wrong guesses).

| Event | Payload | On success | Who |
|-------|---------|------------|-----|
| `register` | `{ username, password, reservation?, invitation?, bootstrapCode?, deviceLabel? }` | `{ session, recoveryCode, kind, admin }`. Log in next with `{ session }`. With the `reservation` of a guest name (or from that guest's own connection) the guest becomes the account and keeps their conversations. `invitation` is required where sign-up is by invitation. | Anyone |
| `resetPassword` | `{ username, recoveryCode, newPassword }` | `{ recoveryCode }` — a new code; the old one is used up. Every device is signed out. | Anyone |
| `changePassword` | `{ currentPassword, newPassword }` | Every other device is signed out. | Accounts |
| `listSessions` | — | `{ sessions: [{ id, label, createdAt, lastUsedAt, current }] }` | Accounts |
| `revokeSession` | `{ id }` | That device is signed out and disconnected at once. | Accounts |
| `logout` | — | This device's session ends; the connection stays open, logged out. A guest keeps their reservation. | Logged in |
| `deleteAccount` | `{ password }` | The account, its sessions and its invitations are removed. | Accounts |
| `createInvitation` | — | `{ id, code, expiresAt }`. Single use, valid for 7 days; the code cannot be read back later. | Administrators |
| `listInvitations` | — | `{ invitations: [{ id, createdAt, expiresAt }] }` | Administrators |
| `revokeInvitation` | `{ id }` | | Administrators |

An account keeps at most 20 signed-in devices (signing in on one more lets the oldest go), a device that has not been used for 30 days is signed out, `deviceLabel` is kept as at most 60 plain characters, and an administrator can have 50 unused invitations at a time. `bootstrapCode` is what registers a name listed in `ADMIN_USERNAMES` (see [Run your own private copy](private-deployment.md)). `register` is for a connection that is not logged in, or a guest registering their own name: anyone else is refused `Already logged in`.

Failure messages: `Invalid username`, `Password must be 8 to 128 characters`, `Username already in use`, `That name is reserved`, `Sign-up is closed`, `An invitation is needed to sign up`, `That invitation is not valid any more`, `Too many sign-ups from this network, try again later`, `Already logged in`, `Wrong username or password`, `Wrong username or recovery code`, `Wrong password`, `Too many attempts. Try again in …`, `Unknown device`, `Unknown invitation`, `Too many unused invitations: revoke some first`, `Only for accounts`, `Only for administrators`, `Not logged in`, `Service is starting, try again`, `The server is busy, try again in a moment`, `Something went wrong, try again`, `Too many requests, slow down`.

The recovery code is shown once and is the only way back into an account whose password is forgotten: there is no email address to send anything to. A wrong password and an unknown account get the same answer, as do a wrong recovery code and an unknown account.

## Server → client

| Event | Sent to | Payload | Meaning |
|-------|---------|---------|---------|
| `loggedin` | The socket that logged in, with an acknowledgement callback when a guest name was just reserved | `{ userId, username, kind, admin, sessionToken, ownStatus, onlineUsers, conversations, groupIds, features, members?, reservation?, session? }` | Login accepted. `ownStatus` is what you have chosen to show (`{ status, statusText, statusClearAt }`), which nobody else is sent. `onlineUsers` is everyone who can be seen (users, below) — including you, unless you are invisible. `conversations` is your 50 most recently active (conversations, below). `features` says what this deployment offers: `{ files, calls }`, and with files on, `maxFileBytes` and `maxFilesPerMessage`. `groupIds` is the id of every group you are in, listed or not: a client that was not connected when you were taken out of one learns it from its absence here. `members` is every account (up to 200, by name), sent only to accounts and only where `MEMBER_DIRECTORY=all`. `sessionToken`, `reservation` and `session` are private to this client. **Acknowledge it**: a newly reserved guest name is provisional until the browser confirms the secret arrived, and is given up if the connection closes first or no confirmation comes within ten seconds — otherwise a secret lost in transit would lock the name against its own owner. |
| `loginError` | The socket that tried | `{ message, retryable?, retryAfterMs?, sessionEnded? }` | For example `Invalid username`, `Username already in use`, `That name belongs to an account — sign in`, `Wrong username or password`, `Already logged in`, `Too many requests, slow down`. `retryable`: the server is still starting, try again shortly. `sessionEnded`: the device session no longer exists. |
| `sessionRevoked` | The sockets being signed out | `{ reason }` | This connection was signed out on purpose — its device was revoked or signed out from another tab of the same browser, the password was changed or reset, the account deleted, the guest name expired or turned into an account, or the account passed 20 signed-in devices and the oldest was let go — and is closed straight after. |
| `newLogin` | Everyone else who is logged in | a user | A user came online (or stopped being invisible), or who they are changed (a guest became an account). Treat as an upsert by `userId`. Sent once per user, however many devices they connect. |
| `userLeft` | Everyone else who is logged in | `{ userId }` | That user's last connection closed — or they chose to be invisible. The two cannot be told apart, on purpose. |
| `presence` | Everyone else who is logged in | `{ userId, status, statusText }` | How a listed user is shown has changed: they chose another status or text, went idle on every device, or came back. |
| `ownStatus` | Your other connections | `{ status, statusText, statusClearAt }` | Your own status was changed on another of your devices, or its text ran out. |
| `message` | Every connection of every member who may read it (in a group, not someone added with or after it), except the one it was sent from | a message, with an acknowledgement callback — except on the author's own other connections, which get it without one | A message in one of your conversations — including your own, sent from another of your devices. **Call the acknowledgement**: it is what records the message as delivered to you, and moves the sender's tick. Each connection is sent the message separately, so each acknowledgement belongs to one person. |
| `receipt` | Whoever wrote the messages it covers, on every connection | `{ conversationId, userId, deliveredUpTo, readUpTo }` | Another member has received or read further. Positions only move forward. This is what the ticks on your own messages are worked out from — so in a group it is sent only to the authors of what was just received or read, not to every member (one message to a group of 20 is 19 of these, not 380); everyone finds all positions in `members` at their next login. It can arrive before `conversationUpdated` describes a brand-new conversation: keep it and apply it then. Someone who joined a group later is not sent a position from before they joined (it would name an earlier message); for them it is `null`, here and in `members`. |
| `conversationUpdated` | Each member, separately | `{ conversation }` | A conversation is new to you or something about it changed (it was just created; the other person is gone; another of your devices read it; a group's members, admin or name changed). Replaces what you had. After the first message of a one-to-one conversation it arrives *after* the `message`; for a change to a group, *before* the system message that records it. |
| `conversationRemoved` | Every connection of someone who left a group or was removed from it | `{ id }` | You are no longer in that group: forget it. |
| `messageDeleted` | Every member who could read the message, on every connection | `{ conversationId, id }` | Its author deleted it. What is left is a marker: the same message with `kind: "deleted"`, no text, no attachments and no reactions. Messages that answered it keep none of its words: their `replyTo` becomes `{ …, text: null, missing: "deleted" }` — change the ones you hold the same way. A `conversationUpdated` follows, with the preview and unread count as they now are. |
| `reaction` | Every member who could read the message, on every connection — the one that asked included | `{ conversationId, id, userId, username, emoji }` | A member reacted to message `id`, replacing any earlier reaction of theirs; `emoji: null`: they took it back. |
| `call:incoming` | Every connection of the person called | `{ callId, conversationId, media, from: { userId, username } }` | Someone is calling. Also sent to a connection that logs in while it rings — unless its user's status is do not disturb. |
| `call:accepted` | The calling device | `{ callId }` | The other person accepted: set the call up. |
| `call:signal` | The other device in the call | `{ callId, description }` or `{ callId, candidate }` | What the other browser says, exactly the fields listed under Calls. |
| `call:peer` | The other device in the call | `{ callId, connected }` | The other device's connection dropped — it has 15 seconds to come back — or is back. |
| `call:ended` | Both devices in the call, and every connection still ringing | `{ callId, reason }` | It is over: `ended`, `declined`, `cancelled`, `missed`, `failed`, or — to the other connections of someone who accepted — `answered-elsewhere`. |
| `history` | The requester only | `{ conversationId, messages, hasMore }` | Up to 100 messages, oldest first. `hasMore`: there are earlier ones; ask again with `before` set to the first message's position. |
| `historyError` | The requester only | `{ conversationId, message }` (`conversationId` is `null` when the request named none that could be read) | `Invalid conversation`, `Invalid position`, `Not logged in`, `Unknown conversation`, `History could not be loaded`, or `Too many requests, slow down`. |
| `memberJoined` / `memberLeft` | Accounts, where `MEMBER_DIRECTORY=all` | `{ userId, username, kind }` / `{ userId }` | An account was created or removed. |
| `memberDirectory` | A guest who has just become an account, where `MEMBER_DIRECTORY=all` | `{ members }` | The whole directory (up to 200 accounts, by name), which they were not entitled to a moment ago. |

The shapes used above:

```js
// a user, as others are shown them
{ userId, username, kind, status, statusText }
//  kind: "guest" | "account" | "bot"
//  status: "online" | "away" | "dnd" — never "invisible": an invisible user is not in any list
//  statusText: a line of their own, possibly empty

// a message — the same object live and in history
{ id, conversationId, from, fromName, kind, text, data?, attachments?, replyTo?, reactions?, timestamp, clientId }
//  from: the author's userId; fromName: their name when it was sent
//  replyTo: the message it answers — { id, from, fromName, text, attachments? } (text: one line, cut short;
//    attachments: how many files). { id, from, fromName, text: null, missing: "deleted" } once that message is
//    deleted, and the same with missing: "expired" once it is older than messages are kept (MESSAGE_TTL_HOURS);
//    { id, from: null, fromName: null, text: null, missing: "unavailable" } for a reader who joined the
//    group after it. Absent when it answers nothing.
//  reactions: [{ userId, username, emoji }], one per member at most. Absent when there are none.
//  kind: "text"; "system" for a change to a group — then text is null and data says what happened (see Groups);
//        "call" for a call that took place or did not — text is null, data is { media, outcome, durationMs } (see Calls);
//        or "deleted" for what is left of a message its author deleted — text is null
//  attachments: [{ id, name, type, size, width?, height?, durationMs?, placeholder? }] — files sent with it (see Files);
//        text may then be ""
//  clientId: the id you gave your own message, null on anyone else's

// a conversation, as you are shown it
{ id, kind, name?, admin?, members, lastMessage, unreadCount }
//  kind: "direct" | "group"; a group also has its name and its admin's userId, and lists its members in the order they joined
//  members: [{ userId, username, deliveredUpTo, readUpTo, joinedAfter?, gone?, bot?, muted?, notify? }]   (positions, or null;
//            `bot: true` marks the demo bot, which a client leaves out of a group's "seen by everyone";
//            `muted: { until }` and `notify: "mentions"` appear on your own entry only — see Notifications)
//           your own entry holds your true positions; everyone else's hold what they let be known —
//           the same thing, except that an invisible member's stand still until they are visible again
//  lastMessage: { id, from, fromName, preview, timestamp, kind?, data?, attachments? } | null
//           null also when the last message is from before you joined; kind and data only when it is not text;
//           attachments: how many files it carries, when it carries any (preview is "" for files alone)
//  unreadCount: messages from others after your read position, at most 99 (system and deleted messages are not counted; of calls, only one you missed)
```

`timestamp` is milliseconds since the Unix epoch. The same message has the same `id` and `timestamp` in the live `message` event, in the sender's acknowledgement, and in `history`. A member marked `gone` no longer exists: the conversation is kept for the other person, who can read it but not add to it.

`disconnect` is Socket.IO's built-in event. Closing the connection takes that connection offline, and the user with it when it was their last; a guest's name stays reserved to their browser, and lapses after the message lifetime without a visit (30 days where messages do not expire).

## Files

Off unless `FILE_STORAGE` is set; `loggedin.features.files` says which. A file's bytes never pass through this server or a socket: the browser sends them straight to storage and fetches them straight from it, each time with a short-lived address that allows exactly one thing.

1. **`requestUpload`** — an account says what it wants to send (`name`, `type`, `size` in bytes; for pictures and video also `width`, `height`, `durationMs` and a `placeholder`, a tiny blurred preview as a data URL of at most 1000 characters). The server checks that the sender may write in the conversation and has room in its allowances, and answers with a `fileId` and an `uploadUrl`.
2. **The browser `PUT`s the file** to `uploadUrl` with exactly the `headers` it was given. The address accepts that type and that many bytes and nothing else, for 15 minutes.
3. **`sendmessage`** with `attachments: [fileId, …]` (at most 10, each your own, uploaded for this conversation, not used before). The server checks that each object really arrived at its declared size before saving the message. `text` may be empty.
4. **`getFileUrl`** — anyone who could read the message (including guests, and never someone who joined a group after it was sent) gets an address good for 5 minutes. Pictures, video, audio and PDF are served to be shown in the page; **everything else — SVG and HTML included — only ever as a download**. With `download: true` anything is served as a download.

- **Allowances.** Uploading is for accounts; guests can receive files. Each request is charged at once, by its declared size, to the account's day, to its client address's day, and to the total stored. An account may have 5 uploads waiting to be sent.
- **Uploads that are never sent.** After 15 minutes the upload address stops working and the upload no longer counts among the 5 waiting. After 30 the reservation is settled: if nothing was uploaded it is undone and costs nothing from then on; if something was, it is deleted and still counts against that day's allowances. Until then it counts against the allowances and the total stored.
- **Lifetime.** A file lasts as long as its message: with `MESSAGE_TTL_HOURS` set, an hourly sweep deletes expired files from storage. A bucket lifecycle rule is a sensible backstop. Deleting a message (`deleteMessage`) deletes its files at once.
- **When storage is full**, uploads are refused for everyone until something expires or is deleted. Administrators can ask how full it is (`getStorageUsage`).

Failure messages: `File sharing is not available here`, `Create an account to send files`, `Invalid file`, `A file can be at most 25 MB`, `Unknown conversation`, `This person is no longer here`, `Send or remove what you have already attached first (at most 5 at a time)`, `You have reached your upload limit for today`, `Too much has been uploaded from this network today`, `Storage is full — no more files can be uploaded for now`, `An attachment is not available — upload it again`, `An attachment was not uploaded completely`, `Unknown file`, `Unknown message`, `Only an administrator can see that`, `Not logged in`, `Could not be saved`, `Too many requests, slow down`.

## Calls

Between two people, sound or sound and picture. The media never passes through this server: the two browsers connect to each other (WebRTC), and what travels over the socket is who is calling whom and what the two browsers say to find a path between them. `loggedin.features.calls` says the server does this.

1. **`call:invite`** `{ to, media }` — `to` is a `userId`, `media` is `"audio"` or `"video"`. Whoever may write to someone may call them. Every connection of the person called receives `call:incoming`; the caller's acknowledgement carries the `callId` and a `secret`.
2. **`call:accept`** from any one of the called person's connections takes the call: its acknowledgement carries that device's own `secret`, the caller receives `call:accepted`, and the other connections stop ringing (`call:ended`, `answered-elsewhere`). `call:decline` refuses it; the caller can `call:cancel` before it is answered; unanswered after 30 seconds it is `missed` (45 seconds for someone who is not shown as connected and whom a notification has to bring to the app).
3. **`call:config`** gives a device that is in the call its `iceServers`: public STUN and, where `TURN_KEY_ID` and `TURN_API_TOKEN` are set, relay credentials made for that call (the provider is asked once per call: both devices are given the same).
4. **`call:signal`** carries one thing to the other device and to nobody else: a `description` (`{ type, sdp }`, `type` one of `offer`, `answer`, `pranswer`, `rollback`, at most 48,000 characters) or a `candidate` (`{ candidate, sdpMid, sdpMLineIndex, usernameFragment }`). Only those fields are passed on.
5. **`call:end`** hangs up from either side, in whatever state the call is. A call ends by itself after 60 minutes. A page that is being closed or reloaded hangs up too — over the socket and, because a browser does not promise to deliver that from a page on its way out, with a beacon to `POST /call/leave` carrying the device's `secret`.

- **What the two browsers settle between themselves.** The server knows nothing of what happens inside a call. Changing what is sent — another microphone or camera, the screen in place of the camera — swaps the track on a sender that is already there, so nothing has to be agreed again; only adding picture to a call that had none does. Beside sound and picture the browsers keep one small data channel (pre-agreed, id 0) on which each says what picture it is sending — `camera`, `screen` or `none` — because a camera that is off still sends black frames, and only its own end knows that is not a picture. When the path between them is lost (a network left or joined, the other device back on a new connection) a new one is looked for by an ICE restart; the caller's browser does so at once and the other's a few seconds later, only if nothing was proposed meanwhile, so that the two do not propose at the same moment.
- **A call belongs to two devices, not to two connections.** If a device's connection drops without `call:end`, the other is told (`call:peer`) and the call waits 15 seconds; a new connection logged in as the same user takes it back with `call:rejoin` and the `secret`. Knowing the `callId` is not enough — the user's other devices know it too. After 15 seconds the call ends as `failed` — or, if it was still ringing (the caller's connection went), as `cancelled`, which to the person called is a call they missed. A device that signs out, or is signed out, is not waited for: its call ends at once (`ended`, or `cancelled` while ringing).
- **One call at a time.** Someone ringing or in a call is `busy`; a caller already in one is refused (`reason: "in-call"`).
- **When the call cannot begin**, the acknowledgement of `call:invite` says why in `reason`: `unavailable` (not connected, and no notification can reach them), `dnd` (they asked not to be disturbed: nothing rings), or `busy`. Two other acknowledgements carry a `reason`: `call:accept` is refused with `answered-elsewhere` when another of the person's devices took the call first, and `call:signal` with `peer-lost` while the other device's connection is down. **Someone invisible is answered for exactly as someone who is not connected**: where the server sends notifications and they have asked for them, both are rung — through a notification, and on whatever devices they have open — and the caller sees the same ringing; otherwise both are `unavailable`. (Someone who has muted the caller, or had asked not to be disturbed before they left, is sent no notification — but the call rings all the same, so the caller cannot tell.) One caller can try the same person who is not there twice in two minutes: after that the answer is `unavailable`, whoever they are.
- **Every call leaves a line in the conversation**: a message of `kind: "call"`, written as the caller's, whose `data` is `{ media, outcome, durationMs }` — `outcome` being how it ended (`ended`, `declined`, `cancelled`, `missed`, `failed`) or why it never rang (`unavailable`, `dnd`, `busy`). So the person called finds a missed call there, whether they were away, invisible or busy (two at most, for a caller who keeps trying someone who is not there within two minutes). A call they missed counts as unread for them, like a message; any other does not. The line cannot be deleted. The client puts it into words for whoever is reading.
- **The demo bot declines.**

Failure messages: `Invalid call`, `Unknown conversation`, `This person is no longer here`, `You are already in a call`, `They cannot be reached right now`, `They have asked not to be disturbed`, `They are in another call`, `Unknown call` (one answer for a call that does not exist, is somebody else's, or is not this device's), `Answered on another device`, `Invalid signal`, `The call has not been answered`, `The other side is not connected right now`, `Not logged in`, `Could not be saved`, `Too many requests, slow down`.

## Notifications

Push notifications for an app that is closed or behind something else, by the Web Push standard: the server signs each push with its own key pair and hands it to the push service of the browser's vendor, encrypted so that only that browser can read it. On only where the three `VAPID_…` settings are present; `GET /config` says so (`push`) and carries the public key a browser subscribes with (`vapidPublicKey`).

1. **`push:subscribe`** `{ subscription: { endpoint, keys: { p256dh, auth } } }` — what the browser's `PushManager.subscribe()` returns. Accounts only, and the subscription belongs to the *device session* that sends it: it ends when that device is signed out, by itself or from another device, when the password changes, and when the account is deleted. An `endpoint` must be an `https:` address at one of the browser vendors' push services (Google, Mozilla, Microsoft, Apple); anything else is refused, so the server can never be made to call an address of someone's choosing. One browser has one subscription, whoever is signed in on it.
2. **`push:unsubscribe`** `{ endpoint }` removes it. **`push:test`** sends a test notification to the asking device, whatever else is true; `expired: true` in a refusal means the push service no longer knows this browser, and it should subscribe again.
3. **`setAttention`** `{ visible }` says whether this connection's page is in front of someone — visible and focused. A connection counts as *looked at* from login (unless it logged in with `visible: false`) until it says otherwise, and not while it has reported itself idle.

**Who is sent a push for a message.** Every member of the conversation who could read it, except: its author; anyone with a connection that is being looked at, on any device; anyone whose status is do not disturb; anyone who has muted the conversation; and, in a group, anyone who asked for mentions only and is not named. Only text messages are pushed — not system lines, not a call's line. Sending the push is never part of sending the message: it cannot fail it or slow it down.

- **`muteConversation`** `{ conversationId, mute, forMinutes? }` — `mute: true` with `forMinutes` (1 minute to a week) mutes until then; without it, until `mute: false`. Any member, guest or account. Nothing else about the conversation changes: its messages arrive and count as unread.
- **`notifyAbout`** `{ conversationId, about }` — in a group, `about: "mentions"` limits pushes to messages that contain `@` followed by your username as a whole word, in any case; `"all"` undoes it.
- Both are answered by `conversationUpdated` on each of your own connections, your entry in `members` then carrying `muted: { until }` (a time in milliseconds, or `null` for "until I say") or `notify: "mentions"`. Nobody else is ever told either.

**What a push carries** — the decrypted payload, for whoever writes another client's service worker:

```js
{ title, body, tag, conversationId?, messageId?, withdrawn?, test?, call?, callId? }
//  title: who it is from (the group's name, for a group); body: the text, shortened — "alice: …" in a group
//  tag: what notifications replace one another by — the conversation's id for a message, "call:<conversationId>" for a call
//  withdrawn: true — the message was deleted: this takes its notification's place and says so
//  test: true — asked for with push:test
//  call: "incoming" | "missed" | "over", with the call's callId — see below
```

- **A deleted message** takes its notification with it: the people who were pushed it are pushed a replacement, unless a later message of the conversation has replaced it already.
- **A call** to someone who is not connected (or is invisible) and has a subscription rings them through a push: `call: "incoming"`, to be shown until dealt with. When the ringing stops it is followed by `"missed"`, or — once the call is answered or declined on one of their devices — by `"over"` to the others, which is to be shown and taken away at once (a push must always show something). All three carry the `callId`, so that what became of one call never replaces the notification of a later one. Someone connected but not looking at the app is sent the same pushes beside `call:incoming`.
- A subscription the push service reports as gone is deleted. A push that cannot be delivered waits at the push service for at most a day, or the message lifetime if that is shorter; an incoming call's only for as long as it rings.

Failure messages: `Notifications are off on this server`, `Only for accounts`, `Invalid subscription`, `Notifications are not on for this device`, `The notification could not be sent — try again in a moment`, `Invalid request`, `Unknown conversation`, `Not logged in`, `Could not be saved`, `Too many requests, slow down`.

## Limits

The server is meant to be reachable by anyone, so each socket is rate-limited (the server's own acknowledgement wait for a delivery is 10 seconds): 10 messages per 10 seconds, 10 history requests per 10 seconds, 30 read reports and 20 reactions per 10 seconds, 10 status changes and 30 idle reports per 10 seconds, 10 group requests per 10 seconds of which at most 5 may add members, 5 logins per 10 seconds, and 5 requests per 10 seconds for anything that checks a password. A request over the limit is refused with `Too many requests, slow down` and has no other effect. Files: 20 upload requests or cancellations a minute, 60 requests for a file's address and 10 for the storage figure per 10 seconds; 10 deletions of a message per 10 seconds. Notifications: 10 subscription changes and 3 test notifications a minute, 20 mute or mention changes and 30 attention reports per 10 seconds. Calls: 6 invitations a minute, 20 answers (accept, decline, cancel, end, rejoin) and 200 signals per 10 seconds — candidates arrive in bursts — and 5 requests for servers per 10 seconds. A single socket payload may not exceed 64 kB, which is room for the largest thing sent this way, a call's session description; every field of every event has its own, much smaller, limit. A connection that sends more is closed.

A new socket costs nothing, so what matters most is also limited per client address: 10 sign-ups and 30 new guest names an hour, and wrong passwords, recovery codes or bootstrap codes — after 5 for one name (20 in all) from an address, each further one has to wait twice as long as the last, up to 15 minutes. These counts are kept in memory and depend on `TRUSTED_PROXY_HOPS` being right for the host.

## Demo bot

With `DEMO_BOT=true` the server adds a user called `demo-bot` who is always online and answers every message that has words in it (not one of files alone) after a short pause, so that someone who opens the app alone has somebody to talk to. To clients it is a user like any other — it appears in the online list (with `kind: "bot"`, so the interface can label it, always `online`, with a fixed status text), and its conversation is created, stored, counted as unread and reloaded exactly as one with a person would be. It can also be added to a group, where it answers only messages that mention `@demo-bot`, and is left out when working out whether everyone has received or read a message. The name `demo-bot` is reserved whether or not the bot is switched on.

## REST

| Method | Path | Response |
|--------|------|----------|
| `GET` | `/online-users` | `{ onlineUsers: [{ userId, username, kind, status, statusText }] }` (users, as above) — `404` where `GUESTS=false`, so a private deployment does not publish its members |
| `GET` | `/proxy-check` | Only with `PROXY_CHECK=true`: `{ connectionFrom, forwardedFor, addressWithHops, configuredHops, addressAsConfigured }` — how the asker's own request arrived |
| `GET` | `/config` | `{ signup: "open" \| "invite" \| "closed", guests: boolean, protocol: 2, push: boolean, vapidPublicKey? }` — which ways in this deployment offers, and whether it sends notifications (then with the public key to subscribe with) |
| `GET` | `/health` | `{ status: "ok", db: "up" \| "down" }` — always `200` while the process is alive, including when the database is down |
| `PUT`, `GET` | `/files/:token` | Only with `FILE_STORAGE=local`: where a file is uploaded to and fetched from in development. The token is signed by the server, names one file and one operation, and expires in minutes; `GET` honours `Range`. With `s3` these addresses are the bucket's own. |
| `POST` | `/call/leave` | Body `{ callId, secret }` as text. Hangs up the call for the device holding that secret; always `204`, whatever was sent (a body over 500 bytes is refused with `413` before it is looked at). What a page sends (as a beacon) while it is being closed, when nothing said over the socket is sure to get out. 30 per minute per client address. |

Clients do not need `/online-users` — presence arrives over the socket, and the client in this repository never calls it — but it is handy for inspection. `/config` is the one thing that client fetches over HTTP: it has to know which ways in to offer before anyone is logged in. Unknown routes return `404` with a JSON body.
