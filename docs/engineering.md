# Engineering notes

[← Back to the README](../README.md)

Why the project is built the way it is, where things live, and what the tests cover.

## Engineering decisions

The parts of this project that took the most thought, and why they are the way they are.

**A person is an id; a conversation is a list of members.** Every identity has a permanent random `userId`, and its username is only a label. A conversation is a stored document with a list of member ids, and that list is the single thing that decides who may read or write there. The id of a one-to-one conversation is built from its two user ids, so either side can work it out and open the chat without asking the server — but the server never authorises anything by reading an id: a test files a conversation under an id that names somebody else, and that somebody still cannot get in. It also means a name that is later freed and taken by another person brings none of its previous owner's conversations with it.

**Read positions are a pair, not a timestamp.** How far someone has read, and where a page of history ends, are stored as a message's timestamp *and* id, compared in the same order history is sorted by. A timestamp alone cannot separate two messages saved in the same millisecond: one would be skipped or repeated at a page boundary, or miscounted as read. A test pages through 230 messages that all share one instant and gets each exactly once. Positions only ever move forward, enforced inside the database update itself.

**One function decides what others see of you.** What a user has chosen (online, away, do not disturb, invisible), whether they are idle, and what everybody else is consequently shown are three different things, and the mapping between them lives in one pure function with a test for every combination. Everything that announces presence goes through one routine that compares how a user was shown before a change with how they are shown after it, and sends exactly the difference — a `presence` update, an arrival, a departure, or nothing. That is what makes invisible trustworthy: an invisible user's "before" and "after" are both "not shown", so nothing they do — changing their text, going idle, connecting a second device, logging in tomorrow — produces any event at all. A test lets an invisible user do all of it while another client records everything it receives.

**Ticks are computed, not stored.** There is no "delivered" or "seen" flag on any message. Each member of a conversation has two positions — how far they have received, how far they have read — and a tick is the answer to "is this message at or before the other person's position?", asked with the same timestamp-and-id comparison as everything else. One update when someone reads a hundred messages, instead of a hundred. Delivery is recorded per device: the server sends each connection its own copy with its own acknowledgement, because a single broadcast comes back as a bundle of acknowledgements that cannot be attributed to anybody.

**Invisible stays invisible in the data, too.** Holding back the live "seen" event would not be enough: the sender's next reload would fetch the stored position and colour the ticks anyway. So every member has *two* sets of positions — the true one, sent only to themself (their own unread counts depend on it), and a published one, which is all anyone else is ever sent. While someone is invisible the published set stands still; when they are visible again it catches up, with one event.

**One view of a conversation.** Everything a client is told about a conversation — at login, when it is created, when something changes — is built by one function, for one recipient at a time. So a rule about what a member may see (for a group: nothing from before they joined, not even in the list preview or the unread count) is written once and cannot be forgotten in one event and kept in another.

**Presence travels only over the socket.** A client receives a snapshot of who is online when it logs in, then an event each time someone arrives or leaves. Because all of these arrive in order on one connection, the list can never be overwritten by a slower HTTP response that is already out of date.

**A name belongs to whoever can prove it.** A guest types a name and is in; the server reserves that name to their browser by handing over a random secret, once, and storing only its hash. An account proves its name with a password instead, from any device, on several at once. Either way a person is a permanent random id inside the server and the name is only its label, so a name that is later freed and taken by someone else does not bring the previous owner's identity with it. The same proof makes reconnection safe: when a connection drops without a clean close, the server still lists the old one until its heartbeat times out, and the returning client takes over from it rather than being told its own name is in use.

**Nothing half-made.** Creating an account touches three things — the name, the password, and the first device session — and returns a recovery code that exists nowhere else. The order is chosen so that no failure in between can leave an account whose code nobody was shown: the device session is stored first and taken back if the account cannot be, and the client waits three times as long for these answers as for any other. A new guest name works the same way: it is provisional until the browser confirms it received the secret.

**Passwords without a mail server.** Accounts have no email address, so there is nothing personal to store and nothing to send. Passwords are hashed with scrypt from Node's standard library, using one of the lower-memory settings from OWASP's guidance (about 32 MiB per hash) and a queue that runs two at a time, because the server this runs on has 512 MB in all. Forgetting a password is covered by a recovery code shown once at sign-up. Wrong guesses are slowed per client address and per address-and-name pair — counted from the moment a check starts, so that a burst sent all at once cannot get in ahead of the count — never per name alone: anyone can read a name in the sidebar, and must not be able to lock its owner out by guessing at it.

**A file never passes through the server.** (With real storage, that is: the local folder used for development and the tests is served by the server itself.) Uploading through the chat server would tie a small machine up with other people's megabytes and make it the thing to attack. Instead the server only does the bookkeeping: it reserves an upload against the sender's allowances and signs an address that accepts exactly that type and that many bytes for a quarter of an hour; the browser sends the bytes to the bucket itself. Sending the message then *copies* the object to a key nobody was ever given an address for, so what a message shows cannot be swapped afterwards by re-using the upload address. Downloads work the same way in reverse, and who may have one is the same rule as who may read the message.

**A call belongs to two devices.** An account can be open on a laptop and a phone, so "the user" is not enough to say who may speak for a call: each of the two devices in it holds a secret of its own, handed over once in an acknowledgement and never sent to anyone else — including the same user's other devices, which know the call's id because they rang too. Only the holder can signal, hang up, or take the call back after its connection dropped. Between the two browsers the connection is set up by "perfect negotiation", with one rule added after a real failure: the answering side never proposes anything before it has answered the first offer.

**One function decides who is notified.** Whether a message is worth a push to someone — not its author, not while any of their devices is in front of them, not on do not disturb, not from a conversation they muted, only when it names them if that is what they asked — is a single pure function with a table of tests, and the sending around it can never fail or delay the message itself. A call asks the same function. What a caller may *learn* from all this is decided as carefully as what is sent: someone invisible, someone who muted the caller and someone who simply is not there all look the same from the calling side.

**Every message has two ids.** The server's id lets the client merge live messages with loaded history without showing anything twice. A second id, generated by the client, covers the case where a message was saved but its acknowledgement was lost in a disconnect: the sender never learned the server's id, but still recognises its own message when it comes back in history, and marks it sent instead of showing it twice or leaving it as failed.

**Acknowledgements instead of error events.** Every send is answered through Socket.IO's acknowledgement callback, so a failure is tied to the exact message that failed. The client sets a timeout on it, because without one a message whose connection dropped would stay "sending" forever.

**The server degrades instead of failing.** Handlers check the database connection before using it and answer immediately when it is down, rather than queueing work and timing out. The first connection is retried with backoff, since the database driver does not retry a failed first attempt by itself.

**Motion that never blocks.** Animations use only transforms and opacity, are kept short, and never delay a state change. Loaded history appears as one block rather than a hundred staggered entrances, and with the system's reduced-motion setting on, movement is removed entirely.

## Repository layout


Three independent packages in one repository: the server at the root, the client in `client/`, and the end-to-end tests in `e2e/`. Each has its own `package.json` and lockfile; server and client share nothing but the protocol, and the server's production install carries no browser.

```
src/                        SERVER
├── index.js                Bootstrap only: create the app, connect to MongoDB, listen
├── app.js                  createApp() — builds Express + HTTP server + Socket.IO, no side effects
├── db.js                   connectDB() with retry, isDatabaseReady()
├── settings.js             Everything that differs between deployments, from the environment
├── routes.js               REST routes (GET /online-users, GET /config, GET /health, POST /call/leave; GET /proxy-check when asked for)
├── bot.js                  The demo bot's identity and replies
├── push.js                 Sending one Web Push, and which addresses a push may ever be sent to
├── turn.js                 Short-lived relay credentials for a call, from the provider
├── rateLimit.js            Sliding-window rate limiter
├── clientAddress.js        A client's real address behind trusted proxies
├── auth/                   Password hashing (queued scrypt), secrets, guessing limits
├── sockets/
│   ├── index.js            Wires everything onto each connection
│   ├── messages.js         Sending, history, delivery to every device with its own acknowledgement, receipts
│   ├── groups.js           Creating a group, adding and removing members, leaving, renaming, succession
│   ├── files.js            Uploads: reserving one, attaching it to a message, who may download it, allowances, sweeps
│   ├── calls.js            Calls: who rings whom, the two devices of a call, relaying what their browsers say
│   ├── push.js             Notifications: a device's subscription, who is told of what, muting, a call's ringing
│   ├── session.js          Guests and accounts: login, sign-up, passwords, hourly housekeeping
│   ├── deviceSessions.js   The devices an account is signed in on, and ending them
│   ├── guesses.js          Limits on guessing a password, recovery code or bootstrap code
│   ├── invitations.js      Invitations, as administrators create, list and revoke them
│   ├── validation.js       What every handler shares: checking a payload, refusing, answering through the acknowledgement
│   ├── status.js           Choosing a status, idle reports, the timer that clears a status text
│   └── presence.js         Who is connected, who can see it, and announcing exactly what changed
├── conversations.js        Conversation ids, what a member may see, the one view sent to clients
├── positions.js            Positions in a conversation: { ts, id } pairs and their order
├── status.js               What a user chooses to show, and the one rule for what others then see
├── storage/                Where files are kept: an S3-compatible bucket, or a local folder for development
└── models/                 Conversation, Message, File, Identity, Session (a signed-in device), Invitation, PushSubscription; ttl.js keeps their expiry indexes
test/                       Server integration tests (real socket clients, in-memory MongoDB)

client/                     CLIENT
├── public/                 sw.js — the service worker: shows a notification for a push, opens the conversation when tapped; caches nothing — and the manifest and icons that make the app installable
└── src/
    ├── App.tsx             Entry screen or chat shell
    ├── components/         EntryScreen, account/ (menu and dialogs), groups/ (new group, details, people picker), files/ (attachments in a message, the full-size viewer, upload chips), call/ (ringing, the call itself, its controls), push/ (notifications dialog, the offer, the mute menu), Sidebar, MessageList, MessageComposer, ConnectionBanner, …
    │   └── ui/             shadcn/ui components (source files, see below)
    ├── hooks/useChat.ts    Connects the chat to the socket: presence, messages, read reports
    ├── hooks/useSessionLogin.ts  Who this tab is: logging in, back in after a reconnect, and out
    ├── hooks/useDraftFiles.ts    The files chosen for the message being written: measured, uploaded, cancelled
    ├── hooks/useCall.ts    The one call the app can be in: the socket's call events, camera and microphone, the connection
    ├── hooks/usePush.ts    This device's notifications: what the browser allows, turning them on and off
    ├── hooks/useTappedConversation.ts  Opening the conversation a tapped notification was about
    ├── lib/call/           A call's state as a pure reducer, the peer connection, devices, quality, ringing
    ├── lib/chatState.ts    Every state change, as a pure reducer (with chatSelectors.ts, messages.ts)
    ├── lib/                socket, requests, stored sessions, server config, motion timings, formatting; files: what kind a file is, measuring and shrinking it before upload, the upload itself, short-lived download addresses
    ├── types/protocol.ts   The wire protocol as TypeScript types
    └── test/               Client tests (the real app against a fake socket)

e2e/                        END-TO-END TESTS
├── stack.js                Starts one whole deployment: MongoDB, the server, the built client
├── profiles.js             The two deployments tested: public demo and private
├── playwright.config.js    One project per profile
└── tests/                  Specs; helpers.js: what a person does, in the tests' words; test.js: the `test` every spec uses, which closes each browser a test opened
```


## What the tests cover

The numbers, and how to run the suites, are in the [README](../README.md#quality).

- **Server tests cover** login and username rules, guest names and their expiry, accounts (sign-up, sign-in, several devices, revoking a device, password change, recovery, deletion, turning a guest into an account), invitations and administrator names, guessing limits, that no secret reaches another client or a log, session takeover, presence, targeted delivery, every send-failure path, malformed payloads, the origin allowlist, rate limits and the payload cap, the demo bot, message expiry, history ordering and its 100-message cap, and behaviour when the database is down, has never connected, or comes back; status and what an invisible user gives away (nothing); delivered and read positions and who is sent them; groups (membership, succession, what a later member may see, races between changes); files (allowances, the upload and download addresses, who may fetch what, deletion, the sweeps); call signalling (ringing every device, the two devices' secrets, dropped connections, every way a call cannot begin); and notifications (who is pushed and who is not, subscriptions and the devices they belong to, muting, a deleted message's notification, calls to someone who is not there); and replies and reactions (what can be answered or reacted to and by whom, a quote losing its words when the message is deleted and showing nothing to someone who joined later, one reaction each under simultaneous requests).
- **Client tests cover** logging in and being refused, the people list through arrivals, reconnects and departures, exactly-once merging of live messages and history, unread counts, both kinds of acknowledgement, lost acknowledgements, the three ways in and which of them a deployment offers, sign-in and sign-up with the recovery code shown once, a forgotten password, the account menu (devices, password change, invitations, signing out, deletion, a guest becoming an account), re-login with the name's reservation or the device session, the stored session, waiting for a server that is not ready, being signed out by the server, and being signed in from another tab; status and its menu, ticks and "seen by", read reports, groups and their dialogs, attaching, uploading, viewing and deleting files, a call from ringing to hanging up against a stand-in for the browser's WebRTC, and notifications — the states a browser can be in, the mute menu, and the service worker itself, run against a stand-in for the worker's world; and replying to and reacting to a message. Elements are found by role and label, the way assistive technology finds them.
- **End-to-end tests** (`e2e/`, Playwright with Chromium) start the whole thing the way it is deployed — an in-memory MongoDB, the real server, and the client built for production and served from its own origin — and drive two to four browsers at once. They cover:
  - a guest name being refused from another browser and kept for its own;
  - two tabs as two people;
  - someone leaving and vanishing from the list promptly;
  - a conversation arriving exactly once on both sides;
  - a message waiting for someone who is away, and the "New messages" line when they return;
  - a status and its text seen by the other person and kept across a reload, and someone invisible looking exactly like someone who left;
  - one tick, two ticks and coloured ticks as a message is saved, received and read — staying at one for someone offline, and uncoloured for an invisible reader;
  - a picture, a video and a PDF sent from one browser and previewed in another from real storage, a wide photo sent smaller, opening full size, downloading, deleting, and the size limit;
  - reload restoring everything;
  - a third person seeing nothing;
  - the bot, alone and in a group;
  - paging back through more than a hundred messages without losing your place;
  - accounts on two browsers with remote sign-out, recovery and deletion;
  - a guest becoming an account;
  - a group of four: made, talked in, joined later (and seeing nothing earlier), renamed, someone removed, the admin leaving and the next taking over;
  - a voice and a video call between two browsers with a made-up camera and microphone — picture and sound really arriving on both sides, a camera turned off and on, another microphone chosen, a screen shared by either side — hung up, declined, missed, ended by leaving the page, and refused to someone who cannot be reached or is not to be disturbed;
  - notifications as far as a browser without a display allows: that the app can be installed, the offer, the dialog's states, muting a conversation, a group set to mentions only, and a notification's link opening its conversation;
  - reactions seen by everyone at once and replies that lead back to what they answer, in a direct chat and in a group — on a phone by holding a message down and pulling it to the right, with touches sent to the browser as a finger would make them;
  - phone-sized screens.

  A second, smaller run uses the private-deployment settings: no guest path, sign-up refused without an invitation, the owner's bootstrap link, an invitation link that works exactly once, writing to a member who is offline, and nothing about the members being public. The suite is run twice in a row before it is trusted, and has no retries: a test that passes on the second attempt is a flaky test.
