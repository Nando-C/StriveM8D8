# Strive Chat

[![CI](https://github.com/Nando-C/StriveM8D8/actions/workflows/ci.yml/badge.svg)](https://github.com/Nando-C/StriveM8D8/actions/workflows/ci.yml)

A real-time chat application: a Node.js + Socket.IO server with MongoDB persistence, and a React + TypeScript client. One-to-one and group conversations, read receipts, file sharing, voice and video calls between browsers, and push notifications — with a message going to the members of its conversation and nobody else, and the app carrying on through dropped connections, server restarts and page reloads. The same code runs as an open public demo or as a private, invitation-only copy for a family or a group of friends.

**Live demo:** <https://strive-chat.vercel.app> — pick any name and message **demo-bot**, who is always online, or open the page in a second tab under another name and talk to yourself. Create an account (a name and a password, nothing else) to send files and turn notifications on. The demo runs on free hosting, so the first connection can take up to a minute while the server wakes.

![A desktop browser and a phone side by side: a message with read ticks, a photo, a status set to away, and a group of three made and talked in](docs/demo.gif)

## Highlights

- **Private by construction.** A message goes to the members of its conversation and nobody else, and who the members are is read from the stored conversation — never from anything a client sends. Tests assert that a third connected user receives nothing, and that knowing a conversation's id opens nothing.
- **Conversations that wait for you.** A message can be sent to someone who is offline; they find it, counted as unread, when they come back — on any device. History loads a page at a time, and a conversation opens at the first message you have not read.
- **Built for unreliable networks.** The client reconnects and signs back in by itself, catches up on messages it missed, and never shows a message twice or loses one that was not sent.
- **Honest about delivery.** Every message you send shows how far it has got: sending, one tick when it is saved, two when it has reached the other person's device, two coloured ticks when they have read it — or not sent, with the reason. Nothing fails silently, and "read" means read: the page visible, in front, and scrolled to the message.
- **Stays up when things break.** If the database is unreachable the server keeps running, and whoever is logged in stays logged in and keeps seeing who is online; sending, history and new logins report an error worth retrying, and the connection is retried until it returns. If the server itself is slow to start, the client says it is waking rather than looking broken.
- **Accessible and responsive.** Usable from the keyboard alone, announced to screen readers, laid out for desktop and phone, with light and dark themes and motion that is switched off when the system asks for reduced motion.
- **Guests and accounts.** Type a name and you are in, with that name kept for your browser; or create an account with a password and use it from several devices at once — with a list of those devices, remote sign-out, and a recovery code in place of an email address.
- **Status that means something.** Online, away (also set by itself after five minutes without activity, and only when *every* one of your devices is idle), do not disturb, and invisible — plus a line of your own that can clear itself after a while. Invisible is real: to everyone else you are indistinguishable from someone who is not connected, yet you can read and write as usual.
- **Group chats.** Up to twenty people, made in two clicks. Each message says who wrote it, the ticks say when *everyone* has it — press them to see who has seen it — and membership is handled the way people expect: anyone can add or leave, the group's admin (its creator, to begin with) can rename and remove, someone added later sees the conversation from that point on, and someone removed loses it at once.
- **File sharing.** Attach, drop or paste files into a message: they upload straight from the browser to private storage with a progress bar, and arrive as a picture grid, a video or audio player, or a download card. Pictures open full size with the arrow keys stepping through the conversation's media; a message, and its files, can be deleted by whoever sent it.
- **Voice and video calls.** Call the person you are talking to from the conversation's header. The call goes straight from one browser to the other; it rings every device they have (and is heard ringing by the caller), can be answered with or without picture, shrinks to a corner so you can keep chatting, and survives a dropped connection or a change of network. In it you can share your screen, choose which microphone, camera and speaker to use (remembered for next time), switch between a phone's two cameras, and are told when the connection is poor. Whatever becomes of it — answered, declined, missed — is a line in the conversation, and a missed call waits as unread. Someone whose app is closed can be called too, if they have turned notifications on: a notification rings them, opens the app on the call when tapped, and says "Missed call" in its place if nobody comes.
- **Notifications, and an app on your phone.** Add it to a phone's Home Screen and it opens in a window of its own. An account can turn notifications on per device: a message that arrives while the app is not in front of you is pushed to it — encrypted for that browser, through the browser vendor's own push service, with no third-party account — and tapping it opens the conversation. Not while you are looking at the app on any device, not on do not disturb, and not from a conversation you have muted (for an hour, eight, or until you say); in a group you can ask to be told only of messages that mention you (`@name`). On an iPhone this needs the Home Screen step first, which the app explains.
- **Replies and reactions.** Answer a particular message — the answer carries a quote of it that leads back to it — and react to any message with an emoji, one each, counted under the message for everyone at once. On a phone a message is pulled to the right to answer it and held down for its menu. Deleting a message takes its words out of every answer that quoted it.
- **1,262 automated tests**, 49 of them driving real browsers against the built app, run on every push by GitHub Actions.

### On a phone

The client is an installable web app: no app store, and nothing to download beyond the page itself.

- **Android (Chrome):** open the site, then **⋮ → Add to Home screen** (or **Install app**).
- **iPhone (Safari):** open the site, then **Share → Add to Home Screen**. On an iPhone this step is required before notifications can be turned on at all — the app says so, and shows the steps, when it is opened in a Safari tab.
- **Notifications** are for accounts (a guest has no device to send to), and are chosen per device: open the account menu, **Notifications**, and turn them on — the browser asks for permission at that tap, never before. "Send a test notification" there shows that it works. A conversation's bell mutes it for an hour, eight hours or until you say; in a group the same menu can limit notifications to messages that mention you.

## Tech stack

| Area | Technologies |
|------|--------------|
| Server | Node.js, Express 4, Socket.IO 4, Mongoose 9, MongoDB; S3-compatible object storage; Web Push (VAPID) |
| Client | React 19, TypeScript, Vite, Tailwind CSS 4, shadcn/ui (Radix), Motion; WebRTC; a hand-written service worker |
| Testing | Vitest, Testing Library, in-memory MongoDB, real Socket.IO clients, Playwright |
| Tooling | pnpm, oxlint, GitHub Actions |

## Architecture

```mermaid
flowchart LR
    subgraph CLIENT["Browser · React client"]
        direction TB
        UI["UI components<br/>entry · people · chat<br/>files · calls"]
        HOOK["useChat · useCall<br/>every event the<br/>server sends"]
        STATE["chatState reducer<br/>presence · conversations<br/>message states"]
        SESSION[("browser storage<br/>session + the name's reservation")]
        UI -- "user actions" --> HOOK
        HOOK -- "actions" --> STATE
        STATE -- "state" --> UI
        HOOK <-.-> SESSION
    end

    subgraph SERVER["Node.js server"]
        direction TB
        GUARDS["Guards<br/>origin allowlist<br/>payload cap · rate limits"]
        HANDLERS["Socket handlers<br/>session · messages · groups<br/>files · calls · push"]
        PRESENCE["Presence<br/>who is online<br/>(in memory)"]
        BOT["Demo bot<br/>optional<br/>always online"]
        GUARDS --> HANDLERS
        HANDLERS <--> PRESENCE
        HANDLERS --> BOT
    end

    DB[("MongoDB<br/>identities · sessions · invitations<br/>conversations · messages · files<br/>push subscriptions")]
    STORE[("Object storage<br/>private bucket")]
    PUSHSVC["Browser vendors'<br/>push services"]
    PEER["The other<br/>browser"]

    CLIENT <== "Socket.IO<br/>WebSocket<br/>events + acks" ==> SERVER
    SERVER -- "Mongoose" --> DB
    SERVER -. "signs short-lived<br/>addresses" .-> STORE
    CLIENT -- "file bytes,<br/>directly" --> STORE
    SERVER -- "Web Push" --> PUSHSVC
    PUSHSVC -. "notification" .-> CLIENT
    CLIENT <-- "call media,<br/>WebRTC" --> PEER
```

**Client.** Nothing but two hooks listens to the server. `useChat` (with `useSessionLogin`, which it uses for logging in) and `useCall` receive every socket event and turn it into actions for a pure reducer — `chatState`, which holds presence, every conversation and the state of each message, and `callState` for the one call. The reducers have no socket, storage or timers in them, which makes every rule about merging and ordering messages testable in isolation. A request that is simply asked and answered — renaming a group, muting a chat, reserving an upload — goes from wherever it is made through one small helper, `ask`, and its effect comes back as an event like any other.

**Server.** Every connection passes the guards first: an origin allowlist applied to the WebSocket handshake, a payload size cap, and per-socket rate limits. The socket handlers validate each payload, take the sender's identity from the server's own state (never from the payload), check membership against the stored conversation, keep the list of who is connected in memory, and read and write through Mongoose. The server is built by a `createApp()` function that neither listens nor connects to a database, so tests can start a fresh, isolated instance for every case.

**Between them.** One WebSocket connection carries everything the two say to each other: logins, messages with acknowledgements, history, presence, receipts, and the setting-up of calls. The client asks the server exactly one thing over HTTP — `GET /config`, which ways in this deployment offers, needed before anyone is logged in — and, as a page is closed, sends one beacon to hang up a call.

**Around them.** Three things deliberately do not pass through the server. (In a real deployment: the local-folder storage used for development is served by the server itself.) A file's bytes go from the browser straight to a private bucket and back, each time with an address the server signed for that one file and that one operation. A call's sound and picture go from one browser to the other. And a notification for a closed app travels through the browser vendor's own push service, encrypted for that browser.

Why it is built this way — the decisions that took the most thought — and where everything lives are in the [engineering notes](docs/engineering.md).

## Quality

Three suites, each testing what the others cannot.

| | Server | Client |
|---|---|---|
| Tests | 641, in 22 files | 572, in 19 files |
| Approach | Real Socket.IO clients against a fresh server per test, with an in-memory MongoDB | The real app rendered against a fake socket; each test plays the server |
| Lint | oxlint | oxlint, including React hooks rules |
| Types | — | TypeScript, checked on every build |

- **CI** runs lint, both unit suites and the client build on every push and pull request, and the browser suite with them, all on Node 24 (`.github/workflows/ci.yml`). When a browser test fails, its trace — every step, with the page as it was — is kept as an artifact.
- **The tests were themselves tested.** For each suite the code was broken on purpose — a check removed, a message broadcast instead of targeted, the token comparison skipped — to confirm that a test fails each time. That exercise exposed, and led to fixing, a test helper that was passing without proving anything.
- **What each suite covers**, test by test, is listed in the [engineering notes](docs/engineering.md#what-the-tests-cover).

```bash
pnpm test               # server
cd client && pnpm test  # client
```

Neither suite needs anything running. The server suite downloads a MongoDB binary the first time; after that each suite takes a few seconds. The browser suite is `pnpm e2e`; what it needs is in [Configuration and scripts](docs/configuration.md#scripts).

## Getting started

You need:

- **Node.js 24** — the version CI and both hosts run
- **[pnpm](https://pnpm.io)** — the version is pinned in each `package.json`; `corepack enable pnpm` sets it up
- **A MongoDB database** — a local `mongod` or a hosted cluster

```bash
# 1. Server (repository root)
pnpm install
cp .env.example .env                  # then fill in the values below

# 2. Client
cd client
pnpm install
cp .env.example .env                  # then set VITE_BACKEND_URL
cd ..

# 3. Run both
pnpm dev:all
```

Then open the address Vite prints (by default `http://localhost:5173`). To try a conversation on your own, open it in a second tab and join with a different name.

`pnpm dev:all` runs the two dev servers side by side with labelled output. They can also be started separately: `pnpm dev` in the root for the server, `pnpm dev` in `client/` for the client.

The settings that must be there: `MONGO_CONNECTION` and `FRONTEND_URL` (the client's origin, e.g. `http://localhost:5173`) in the server's `.env`, and `VITE_BACKEND_URL` (the server's address, e.g. `http://localhost:3001`) in `client/.env`. If the client stays on "Connecting…", the usual cause is that its origin is missing from `FRONTEND_URL`. Everything else is optional and described in [Configuration and scripts](docs/configuration.md).

## Documentation

| | |
|---|---|
| [Protocol reference](docs/protocol.md) | Every event and payload, for anyone writing another client: messages, groups, accounts, files, calls, notifications, limits, REST |
| [Deployment](docs/deployment.md) | The three pieces and the three optional ones, in order, with a worked example on Atlas, Render and Vercel |
| [Run your own private copy](docs/private-deployment.md) | An invitation-only deployment for a family or a group of friends, and what free hosting cannot do |
| [Configuration and scripts](docs/configuration.md) | Every environment variable and every command |
| [Engineering notes](docs/engineering.md) | The design decisions, the repository layout, and what the tests cover |

## Known limitations

- **A forgotten password and a lost recovery code cannot be recovered.** There is no email address on an account, by design.
- **A guest's name works in one browser only.** It is held by a secret kept in that browser: clear the browser's data, or use another device, and the name cannot be taken back until it lapses. An account is the way to use a name from several places.
- **Calls are between two people.** There are no group calls, and a call is not recorded or relayed through the server — which also means the server cannot bridge two browsers that find no path to each other where no relay is configured.
- **Notifications are for accounts, and are only as good as the platform's.** A notification can alert once: it cannot ring like a phone, so a call to a closed app is one alert and a notification that stays. On an iPhone the app must be added to the Home Screen first, and notifications there are not replaced or withdrawn as they are elsewhere — a deleted message's notification, or "Incoming call" after the call was missed, stays beside the one that should have replaced it. There are no mention suggestions while typing; `@name` has to be typed out.
- **A group has one admin and no roles beyond that.** Messages cannot be edited; their author can delete them. The demo bot answers in a group only when mentioned.
- **Files are not scanned for malware.** On a public deployment accounts are free to create, so the total-storage ceiling is the real limit: when it is reached, uploads stop for everyone until files expire. A message carries at most five files from this client (the server allows an account five uploads waiting to be sent). Pictures in formats browsers cannot show (HEIC, for instance) arrive as a download rather than a preview.
- **At login a user is sent their 50 most recently active conversations.** Older ones still exist and receive messages, but are not listed until something happens in them.
- **Single instance.** Who is online, which calls are under way and the rate limits live in the server's memory, so the server cannot be scaled to several instances as it stands — and a call that is ringing when the server is replaced is lost.
- **On the live demo:** messages and their files are deleted automatically a day after they are sent, and because the server sleeps when idle on free hosting, the first visitor after a quiet spell waits for it to wake — the client says so while it waits — and nobody can be notified or rung while it sleeps.

### What would come next

- **Group calls**, which need a media server: a call here is between two browsers.
- **Horizontal scaling**, moving presence into Redis and using Socket.IO's Redis adapter.
- **More browsers.** The end-to-end suite runs in Chromium only; Firefox and WebKit would be a configuration change and a longer run.

## Background

This began as a bootcamp exercise at Strive School: build a one-to-one chat on top of Socket.IO's per-socket rooms, with a list of users and their previous messages. The first version, written during the course, used two shared rooms and stored nothing. It was later rebuilt to do what the brief asked for, and then taken further: a redesigned protocol, persistence, a new client, tests and CI.

## Author

Built by [Nando-C](https://github.com/Nando-C).

## License

[MIT](LICENSE)
