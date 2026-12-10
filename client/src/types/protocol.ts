// Wire protocol shared with the server (see ../../../src/sockets/ and docs/protocol.md).
//
// These types are a hand-maintained copy, on purpose: the server is plain JavaScript and the
// two packages are independent, so there is no shared-types package. When the server's
// protocol changes, this file changes in the same commit.

/** The version of this protocol. Sent when connecting; the server refuses any other. */
export const PROTOCOL_VERSION = 2

/**
 * Someone as everyone else sees them. `userId` is permanent and is what everything refers
 * to; the username is only its label. Nothing here says which connection anyone is on.
 */
export interface PublicUser {
  userId: string
  username: string
  kind: UserKind
  /** What they are shown as. Never `invisible`: an invisible user is not listed at all. */
  status: ShownStatus
  /** A line of their own, possibly empty. */
  statusText: string
}

/** An entry of the member directory: an account, whether or not it is connected. */
export type Member = Pick<PublicUser, 'userId' | 'username' | 'kind'>

/** What a user can choose to show. */
export type Status = 'online' | 'away' | 'dnd' | 'invisible'
/** What others can be shown. `away` is also shown for an online user who is idle. */
export type ShownStatus = Exclude<Status, 'invisible'>

/** A user's own status: what they chose, which only they are told. */
export interface OwnStatus {
  status: Status
  statusText: string
  /** When the text clears itself, in milliseconds since the epoch; `null` if it stays. */
  statusClearAt: number | null
}

export interface SetStatusPayload {
  status?: Status
  /** At most 80 characters. '' removes it. */
  text?: string
  /** How long the text stays, 1 minute to a week; `null` for until it is changed. */
  clearAfterMinutes?: number | null
}

export interface PresencePayload {
  userId: string
  status: ShownStatus
  statusText: string
}

/** A point in a conversation: a message's timestamp and id. See lib/positions.ts. */
export interface Position {
  ts: number
  id: string
}

/** A guest holds a name with a secret kept in one browser; an account has a password. */
export type IdentityKind = 'guest' | 'account'

/** What a listed user can be: the demo bot is listed too. */
export type UserKind = IdentityKind | 'bot'

/** Every acknowledgement that is not `SendMessageAck` has this shape. */
export type Ack<Result = object> =
  | ({ ok: true } & Result)
  | {
      ok: false
      message: string
      /** Nothing was wrong with the request: the server could not deal with it right now. */
      retryable?: boolean
      /** Too many wrong guesses: how long until another attempt is accepted. */
      retryAfterMs?: number
    }

// ---------- client → server

/** As a guest: a free name is reserved to this browser; a reserved one needs its secret. */
export interface GuestLoginPayload {
  username: string
  /** The secret from the `loggedin` that first reserved this name. */
  reservation?: string
}

/** To an account, with its password. Answered with a new device `session`. */
export interface PasswordLoginPayload {
  username: string
  password: string
  /** Shown in the account's list of devices, e.g. "Firefox on Linux". */
  deviceLabel?: string
  sessionToken?: string
}

/** To an account, with the device session from an earlier sign-in or sign-up. */
export interface ResumeLoginPayload {
  session: string
  /**
   * The token from this device's previous `loggedin`, so a reconnect replaces its old
   * connection instead of counting as one more device. Proves nothing by itself.
   */
  sessionToken?: string
}

/**
 * `visible: false`: the page is logging in behind something (a background tab, another
 * window). The server takes a new connection to be looked at unless told so here, or
 * later by `setAttention`.
 */
export type LoginPayload = (GuestLoginPayload | PasswordLoginPayload | ResumeLoginPayload) & { visible?: boolean }

export interface RegisterPayload {
  username: string
  password: string
  /** Turns the guest who holds this name into the account, keeping their conversations. */
  reservation?: string
  /** Required where sign-up is by invitation (see `GET /config`). */
  invitation?: string
  /** Only for a deployment's owner, registering an administrator name. */
  bootstrapCode?: string
  deviceLabel?: string
}

export type RegisterAck = Ack<{
  /** The device session: log in with it (`{ session }`), and keep it for next time. */
  session: string
  /** Shown once. The only way back into the account if the password is forgotten. */
  recoveryCode: string
  kind: 'account'
  admin: boolean
}>

export interface ResetPasswordPayload {
  username: string
  recoveryCode: string
  newPassword: string
}

/** The old recovery code is used up; this is its replacement. */
export type ResetPasswordAck = Ack<{ recoveryCode: string }>

export interface ChangePasswordPayload {
  currentPassword: string
  newPassword: string
}

export interface DeviceSession {
  id: string
  label: string
  createdAt: number
  lastUsedAt: number
  /** The session this very connection is using. */
  current: boolean
}

export type NoPayload = Record<string, never>

export interface Invitation {
  id: string
  createdAt: number
  expiresAt: number
}

export interface SendMessagePayload {
  /** See lib/conversationId.ts for the id of a direct conversation. */
  conversationId: string
  /** May be empty when there are attachments. */
  text: string
  /** Generated by this client for each message; comes back on the message itself. */
  clientId: string
  /** Files uploaded beforehand (`requestUpload`), by id: at most ten. */
  attachments?: string[]
  /** The id of the message this one answers: one said in the same conversation. */
  replyTo?: string
}

/** A file sent with a message. Fetched through `getFileUrl`; nothing here says where it is stored. */
export interface Attachment {
  id: string
  name: string
  /** Its media type, as the uploader's browser reported it. */
  type: string
  /** In bytes. */
  size: number
  /** Images and videos, when the uploader's browser could measure them. */
  width?: number
  height?: number
  /** Audio and video. */
  durationMs?: number
  /** A tiny blurred preview, as a data URL. */
  placeholder?: string
}

/** What a client says about a file it wants to upload. */
export interface RequestUploadPayload {
  conversationId: string
  name: string
  type: string
  size: number
  width?: number
  height?: number
  durationMs?: number
  placeholder?: string
}

export type RequestUploadAck =
  | {
      ok: true
      fileId: string
      /** Where to `PUT` the file's bytes, with exactly these headers. Good for `expiresInSeconds`. */
      uploadUrl: string
      headers: Record<string, string>
      expiresInSeconds: number
    }
  | { ok: false; message: string }

export type FileUrlAck = { ok: true; url: string; expiresInSeconds: number } | { ok: false; message: string }

/** Administrators: how much is stored, and how much may be. */
export type StorageUsageAck = { ok: true; usedBytes: number; maxBytes: number; files: number } | { ok: false; message: string }

/** What this deployment offers. */
export interface Features {
  /** Whether files can be sent at all. (Sending them is for accounts; anyone can receive them.) */
  files: boolean
  /** Whether this server sets up calls. (Absent from a server older than they are.) */
  calls?: boolean
  maxFileBytes?: number
  maxFilesPerMessage?: number
}

// ---------- notifications

/**
 * What a push carries, from the server to the service worker (`public/sw.js`, which is
 * a plain script and cannot import this: keep the two in step).
 */
export interface PushPayload {
  title: string
  body: string
  /** What notifications replace one another by: the conversation. */
  tag: string
  /** Absent on a test notification. */
  conversationId?: string
  messageId?: string
  /** The message was deleted: this takes its notification's place, quietly. */
  withdrawn?: true
  /** Asked for from the Notifications dialog: shown even with the app in front. */
  test?: true
  /**
   * About a call: `incoming` (it is ringing — the notification stays until dealt with),
   * `missed` (takes the ringing one's place) or `over` (answered or declined on another
   * device: the ringing one is taken away).
   */
  call?: 'incoming' | 'missed' | 'over'
  /** Which call that is: what became of one call never replaces another's ringing. */
  callId?: string
}

/** A browser's push subscription, as `PushSubscription.toJSON()` gives it. */
export interface PushSubscriptionPayload {
  /** Where its push service takes notifications for it. */
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** `mute: true` with `forMinutes` (1 minute to a week) mutes for that long; without, until unmuted. */
export interface MuteConversationPayload {
  conversationId: string
  mute: boolean
  forMinutes?: number | null
}

/** In a group: notifications for everything said there, or only for what names the user ("@name"). */
export interface NotifyAboutPayload {
  conversationId: string
  about: 'all' | 'mentions'
}

// ---------- calls
//
// The sound and pictures of a call go from one browser to the other; what goes through
// the server is who is calling whom, and what the two browsers say to set it up.

export type CallMedia = 'audio' | 'video'

/** How a call came out, as the line it leaves in the conversation records it (`kind: 'call'`, in `data`). */
export type CallOutcome = 'ended' | 'declined' | 'cancelled' | 'missed' | 'busy' | 'dnd' | 'unavailable' | 'failed'

export interface CallRecord {
  media: CallMedia
  outcome: CallOutcome
  /** How long the two were in it; 0 if it was never answered. */
  durationMs: number
}

/** Why a call is over. `answered-elsewhere`: on another of the user's devices — it goes on there. */
export type CallEndReason = Exclude<CallOutcome, 'busy' | 'dnd' | 'unavailable'> | 'answered-elsewhere'

/** Someone is calling. Sent to every device of the person called. */
export interface CallIncomingPayload {
  callId: string
  conversationId: string
  media: CallMedia
  from: NamedUser
}

export interface CallEndedPayload {
  callId: string
  reason: CallEndReason
}

/** What one browser tells the other to set the call up: a session description, or a candidate path. */
export type CallSignal =
  | { description: { type: 'offer' | 'answer' | 'pranswer' | 'rollback'; sdp: string } }
  | { candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null; usernameFragment: string | null } }

export type CallSignalPayload = { callId: string } & CallSignal

/** A server to find a path through, as `RTCPeerConnection` takes it. `username` and `credential`: a relay's, good for one call. */
export interface IceServer {
  urls: string[]
  username?: string
  credential?: string
}

/**
 * The answer to `call:invite`. `secret` is this device's hold on the call: kept in memory
 * only, and presented (`call:rejoin`) to take the call back after a dropped connection.
 * A refusal may say why in `reason`: the other person is `unavailable`, `busy`, or asked
 * not to be disturbed (`dnd`), or the user is in a call already (`in-call`).
 */
export type CallInviteAck =
  | { ok: true; callId: string; secret: string }
  | { ok: false; message: string; reason?: 'unavailable' | 'busy' | 'dnd' | 'in-call' }

/** `reason: 'answered-elsewhere'`: another of the user's devices took it first. */
export type CallAcceptAck = { ok: true; secret: string } | { ok: false; message: string; reason?: 'answered-elsewhere' }

export type CallRejoinAck =
  | { ok: true; state: 'ringing' | 'active'; media: CallMedia; peerConnected: boolean }
  | { ok: false; message: string }

/** `reason: 'peer-lost'`: the other device's connection is down just now; it may be back. */
export type CallSignalAck = { ok: true } | { ok: false; message: string; reason?: 'peer-lost' }

export interface MessageDeletedPayload {
  conversationId: string
  id: string
}

/** One member's answer to a message with an emoji: each member has one at most. */
export interface Reaction {
  userId: string
  username: string
  emoji: string
}

/** Someone reacted to message `id`; `emoji: null`: they took their reaction back. */
export interface ReactionPayload {
  conversationId: string
  id: string
  userId: string
  username: string
  emoji: string | null
}

export interface ReactPayload {
  id: string
  /** One of the emoji the server offers; `null` (or absent) takes one's reaction back. */
  emoji?: string | null
}

/**
 * The message another one answers, as it was when the answer was sent. `missing`: it has
 * since been deleted (`deleted` — who wrote it is still said), or it is from before the
 * reader joined the group (`unavailable` — nothing of it is said), or it is older than
 * messages are kept on this server (`expired`). `text` is one line, cut short.
 */
export interface Quote {
  id: string
  from: string | null
  fromName: string | null
  text: string | null
  /** How many files it had, if any. */
  attachments?: number
  missing?: 'deleted' | 'expired' | 'unavailable'
}

export type SendMessageAck =
  | { ok: true; id: string; timestamp: number }
  | { ok: false; message: string }

export interface GetHistoryPayload {
  conversationId: string
  /** Ask for the page that ends just before this position ("load earlier messages"). */
  before?: Position
}

export interface MarkReadPayload {
  conversationId: string
  upTo: Position
}

/** 1 to 50 characters; one to nineteen other people, each of whom must exist. */
export interface CreateGroupPayload {
  name: string
  userIds: string[]
}

/** Any member may add people, up to twenty members in all. */
export interface AddMembersPayload {
  conversationId: string
  userIds: string[]
}

// ---------- server → client

export interface ConversationMember {
  userId: string
  /** A copy kept with the conversation: the member's identity may no longer exist. */
  username: string
  /** Groups: this member sees only what came after it. */
  joinedAfter?: Position
  /**
   * How far they have received and read. For other members this is what they let be
   * known: while someone is invisible, theirs stands still.
   */
  deliveredUpTo: Position | null
  readUpTo: Position | null
  /** Direct chats: this person's identity was removed. Nothing more can be sent. */
  gone?: true
  /** The demo bot: it has no device, and in a group reads only what is addressed to it. */
  bot?: true
  /**
   * Only ever on the user's own entry: they have muted this conversation — until then
   * (milliseconds since the epoch), or until they say otherwise (`null`).
   */
  muted?: { until: number | null }
  /** Only ever on the user's own entry, in a group: notified only of messages that name them. */
  notify?: 'mentions'
}

export interface LastMessage {
  id: string
  from: string
  fromName: string
  /** One line, at most 80 characters. '' for a message that is not text. */
  preview: string
  timestamp: number
  /** Only when the last message is not text: its kind and structured content. */
  kind?: MessageKind
  data?: unknown
  /** How many files it carries, if any. */
  attachments?: number
}

/** A conversation as this user is shown it. */
export interface ConversationSummary {
  id: string
  kind: 'direct' | 'group'
  name?: string
  /** Groups: the `userId` of the member who may rename it and remove people. */
  admin?: string | null
  /** Groups: in the order they joined. */
  members: ConversationMember[]
  /** `null` if there is none, or none this user may see. */
  lastMessage: LastMessage | null
  /** Messages from others after this user's read position, up to 99. System messages are not counted. */
  unreadCount: number
}

export interface LoggedInPayload {
  userId: string
  username: string
  kind: IdentityKind
  /** Administrators can invite people where sign-up is by invitation. */
  admin: boolean
  /** Private to this client. Never sent to anyone else. */
  sessionToken: string
  /** What this deployment offers. (Absent from a server that predates files.) */
  features?: Features
  /** Guests, once: the secret that reserves the name. Sent only when the name was just reserved. */
  reservation?: string
  /** Accounts, after a password login: the new device session. */
  session?: string
  /** What this user has chosen to show. */
  ownStatus: OwnStatus
  /** Everyone online who can be seen — which leaves this user out while they are invisible. */
  onlineUsers: PublicUser[]
  /** This user's conversations, most recently active first (at most 50). */
  conversations: ConversationSummary[]
  /** Every group this user is in, listed above or not. (Absent from a server that predates groups.) */
  groupIds?: string[]
  /** Only where the deployment lists every account, and only for accounts: all of them. */
  members?: Member[]
}

export interface LoginErrorPayload {
  message: string
  /** The server could not check anyone right now (it is starting up): try again shortly. */
  retryable?: boolean
  /** Too many wrong guesses: how long until another attempt is accepted. */
  retryAfterMs?: number
  /** The device session no longer exists: forget it and ask for the password. */
  sessionEnded?: boolean
}

/** This connection was signed out on purpose, and is about to be closed by the server. */
export interface SessionRevokedPayload {
  reason: string
}

export interface UserLeftPayload {
  userId: string
}

export type MessageKind = 'text' | 'system' | 'call' | 'deleted'

/** Someone named in a system message, as they were called then: they may be gone by now. */
export interface NamedUser {
  userId: string
  username: string
}

/**
 * The `data` of a `system` message in a group: what happened, to be put into words by
 * the client. `actor` is who did it (and the author of the message).
 */
export type GroupEvent =
  | { event: 'created'; actor: NamedUser; name: string; targets: NamedUser[] }
  | { event: 'added'; actor: NamedUser; targets: NamedUser[] }
  | { event: 'removed'; actor: NamedUser; target: NamedUser }
  | { event: 'left'; actor: NamedUser }
  | { event: 'renamed'; actor: NamedUser; name: string }

/** A message, live or in history: the same shape, and the same `id`, in both. */
export interface Message {
  id: string
  conversationId: string
  /** The author's `userId`. */
  from: string
  /** The author's username when the message was sent. */
  fromName: string
  kind: MessageKind
  /** `null` for kinds that carry no text. */
  text: string | null
  /** Structured content of system (see `GroupEvent`) and call messages. */
  data?: unknown
  /** Files sent with it. Absent when there are none. */
  attachments?: Attachment[]
  /** The message it answers. Absent when it answers none. */
  replyTo?: Quote
  /** Absent when there are none. */
  reactions?: Reaction[]
  timestamp: number
  /** The id this client gave the message when sending it; `null` on anyone else's. */
  clientId: string | null
}

export interface HistoryPayload {
  conversationId: string
  /** Up to 100 messages, oldest first. */
  messages: Message[]
  /** Whether there are messages before the first of these. */
  hasMore: boolean
}

export interface HistoryErrorPayload {
  /** Echoed from the request, or `null` if the request did not carry a string. */
  conversationId: string | null
  message: string
}

/** Where another member of a conversation now stands — as far as others may know. */
export interface ReceiptPayload {
  conversationId: string
  userId: string
  deliveredUpTo: Position | null
  readUpTo: Position | null
}

export interface ConversationUpdatedPayload {
  conversation: ConversationSummary
}

/** This user is no longer in that group (they left, or were removed): forget it. */
export interface ConversationRemovedPayload {
  id: string
}

// ---------- event maps for socket.io's typed sockets

export interface ServerToClientEvents {
  /** Acknowledge it (call `confirm`): for a newly reserved guest name, the server waits to hear that the secret arrived. */
  loggedin: (payload: LoggedInPayload, confirm?: () => void) => void
  loginError: (payload: LoginErrorPayload) => void
  sessionRevoked: (payload: SessionRevokedPayload) => void
  /** A user came online, or what is known about an online user changed: upsert by `userId`. */
  newLogin: (payload: PublicUser) => void
  userLeft: (payload: UserLeftPayload) => void
  /** How an online user is shown has changed. */
  presence: (payload: PresencePayload) => void
  /** This user's own status changed on another of their devices, or its text ran out. */
  ownStatus: (payload: OwnStatus) => void
  /** Acknowledge it (call `ack`): that is what tells the sender it was delivered to this device. */
  message: (payload: Message, ack?: () => void) => void
  /** Another member received or read up to here. */
  receipt: (payload: ReceiptPayload) => void
  /** A conversation is new to this user, or something about it changed: replace it. */
  conversationUpdated: (payload: ConversationUpdatedPayload) => void
  conversationRemoved: (payload: ConversationRemovedPayload) => void
  /** A message's author deleted it: what is left is a marker (`kind: 'deleted'`). */
  messageDeleted: (payload: MessageDeletedPayload) => void
  /** To everyone who can read the message, the one who reacted included. */
  reaction: (payload: ReactionPayload) => void
  'call:incoming': (payload: CallIncomingPayload) => void
  /** To the calling device: the other person accepted. */
  'call:accepted': (payload: { callId: string }) => void
  'call:ended': (payload: CallEndedPayload) => void
  /** From the other device in the call, and from nobody else. */
  'call:signal': (payload: CallSignalPayload) => void
  /** The other device's connection dropped (it has a while to come back), or is back. */
  'call:peer': (payload: { callId: string; connected: boolean }) => void
  /** Member directory only: an account was created / removed. */
  memberJoined: (payload: Member) => void
  /** The whole directory: sent to a guest at the moment they become an account. */
  memberDirectory: (payload: { members: Member[] }) => void
  memberLeft: (payload: UserLeftPayload) => void
  history: (payload: HistoryPayload) => void
  historyError: (payload: HistoryErrorPayload) => void
}

export interface ClientToServerEvents {
  login: (payload: LoginPayload) => void
  sendmessage: (payload: SendMessagePayload, ack: (response: SendMessageAck) => void) => void
  getHistory: (payload: GetHistoryPayload) => void
  setStatus: (payload: SetStatusPayload, ack: (response: Ack<OwnStatus>) => void) => void
  /** Nobody has used this page for a while / somebody is using it again. */
  setIdle: (payload: { idle: boolean }, ack: (response: Ack) => void) => void
  /** This page is in front of someone (visible, in the window that has focus) — or no longer is. */
  setAttention: (payload: { visible: boolean }, ack: (response: Ack) => void) => void
  /** Accounts only: this browser wants notifications. Asked again at each login, which keeps it current. */
  'push:subscribe': (payload: { subscription: PushSubscriptionPayload }, ack: (response: Ack) => void) => void
  'push:unsubscribe': (payload: { endpoint: string }, ack: (response: Ack) => void) => void
  /** Sends a notification to this device. `expired`: it is not subscribed (any more). */
  'push:test': (payload: NoPayload, ack: (response: { ok: true } | { ok: false; message: string; expired?: boolean }) => void) => void
  /** The answer is `conversationUpdated`, on every device of the user's. */
  muteConversation: (payload: MuteConversationPayload, ack: (response: Ack) => void) => void
  notifyAbout: (payload: NotifyAboutPayload, ack: (response: Ack) => void) => void
  /** "I have read this conversation up to here." */
  markRead: (payload: MarkReadPayload, ack: (response: Ack) => void) => void
  /** One's own messages only. */
  deleteMessage: (payload: { id: string }, ack: (response: Ack) => void) => void
  /** The answer that matters is `reaction`, which the asker is sent too. */
  react: (payload: ReactPayload, ack: (response: Ack) => void) => void
  requestUpload: (payload: RequestUploadPayload, ack: (response: RequestUploadAck) => void) => void
  /** Takes back an upload that has not been sent with a message. */
  cancelUpload: (payload: { fileId: string }, ack: (response: Ack) => void) => void
  /** `download`: an address that saves the file rather than showing it. */
  getFileUrl: (payload: { fileId: string; download?: boolean }, ack: (response: FileUrlAck) => void) => void
  getStorageUsage: (payload: Record<string, never>, ack: (response: StorageUsageAck) => void) => void
  /** Calls `to` (a userId): rings every device they have connected. */
  'call:invite': (payload: { to: string; media: CallMedia }, ack: (response: CallInviteAck) => void) => void
  'call:accept': (payload: { callId: string }, ack: (response: CallAcceptAck) => void) => void
  'call:decline': (payload: { callId: string }, ack: (response: Ack) => void) => void
  /** The caller, before it is answered. */
  'call:cancel': (payload: { callId: string }, ack: (response: Ack) => void) => void
  /** Hanging up, in whatever state the call is. */
  'call:end': (payload: { callId: string }, ack: (response: Ack) => void) => void
  'call:rejoin': (payload: { callId: string; secret: string }, ack: (response: CallRejoinAck) => void) => void
  /** Only for a device that is in the call. */
  'call:config': (payload: { callId: string }, ack: (response: Ack<{ iceServers: IceServer[] }>) => void) => void
  'call:signal': (payload: CallSignalPayload, ack: (response: CallSignalAck) => void) => void
  createGroup: (payload: CreateGroupPayload, ack: (response: Ack<{ conversationId: string }>) => void) => void
  addMembers: (payload: AddMembersPayload, ack: (response: Ack) => void) => void
  /** The group's admin only. */
  removeMember: (payload: { conversationId: string; userId: string }, ack: (response: Ack) => void) => void
  leaveGroup: (payload: { conversationId: string }, ack: (response: Ack) => void) => void
  /** The group's admin only. */
  renameGroup: (payload: { conversationId: string; name: string }, ack: (response: Ack) => void) => void
  register: (payload: RegisterPayload, ack: (response: RegisterAck) => void) => void
  resetPassword: (payload: ResetPasswordPayload, ack: (response: ResetPasswordAck) => void) => void
  changePassword: (payload: ChangePasswordPayload, ack: (response: Ack) => void) => void
  deleteAccount: (payload: { password: string }, ack: (response: Ack) => void) => void
  // The requests below that need no data still send an (empty) object, so that every
  // request has the same shape: a payload, then the acknowledgement.
  listSessions: (payload: NoPayload, ack: (response: Ack<{ sessions: DeviceSession[] }>) => void) => void
  revokeSession: (payload: { id: string }, ack: (response: Ack) => void) => void
  logout: (payload: NoPayload, ack: (response: Ack) => void) => void
  /** Administrators only. The code is returned this once. */
  createInvitation: (payload: NoPayload, ack: (response: Ack<Invitation & { code: string }>) => void) => void
  listInvitations: (payload: NoPayload, ack: (response: Ack<{ invitations: Invitation[] }>) => void) => void
  revokeInvitation: (payload: { id: string }, ack: (response: Ack) => void) => void
}
