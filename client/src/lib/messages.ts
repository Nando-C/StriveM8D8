import { describeCall, isMissedCall } from '@/lib/callEvents'
import { describeGroupEvent } from '@/lib/groupEvents'
import { sameReactions, withReaction } from '@/lib/reactions'
import type { Attachment, Message, MessageKind, Quote, Reaction, ReactionPayload } from '@/types/protocol'

export type MessageStatus = 'sent' | 'pending' | 'failed'

/** One message as the UI shows it, whether it arrived live, from history, or was typed here. */
export interface LocalMessage {
  /** Stable React key: survives the pending → sent transition of the user's own messages. */
  key: string
  /** The server's id. `null` until the server has confirmed the message. */
  id: string | null
  /** The id this client generated when sending. `null` for messages it did not send. */
  clientId: string | null
  /** The author's `userId`. */
  from: string
  /** The author's name when the message was sent. */
  fromName: string
  kind: MessageKind
  text: string
  /** What a system message says happened (see lib/groupEvents.ts). */
  data?: unknown
  /** Files sent with it. */
  attachments?: Attachment[]
  /** The message it answers. */
  replyTo?: Quote
  reactions?: Reaction[]
  timestamp: number
  /** Sent by the logged-in user (from this device or another). */
  own: boolean
  status: MessageStatus
  /** Why a failed message failed. */
  error?: string
  /**
   * When this client saw the message arrive or sent it (its own clock), or `null` for a
   * message that came from history. Only used to decide whether it animates in.
   */
  arrivedAt: number | null
}

/** A text on one line: what a preview of it starts from. */
export const oneLine = (text: string) => text.trim().replace(/\s+/g, ' ')

const PREVIEW_LENGTH = 80

/** The text shown under a conversation's name in the list, cut as the server cuts it. */
export const previewOf = (text: string) => {
  const flat = oneLine(text)
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH)}…` : flat
}

/** Whether a message is something somebody said: not a line about a group or a call, not what is left of a deleted one. */
export const isSaid = (message: Pick<LocalMessage, 'kind'>) => message.kind === 'text'

/** Whether a message from someone else is news to the user: something said, or a call they missed. (As the server counts.) */
export const isToRead = (message: Pick<LocalMessage, 'kind' | 'data'>) =>
  isSaid(message) || (message.kind === 'call' && isMissedCall(message.data))

/**
 * The words for something that happened rather than was said — to a group, or a call —
 * as `ownUserId` reads it; `null` for any other kind of message.
 */
export const eventLine = (message: { kind?: MessageKind; data?: unknown; own: boolean }, ownUserId: string | null): string | null =>
  message.kind === 'call' ? describeCall(message.data, message.own)
    : message.kind === 'system' ? describeGroupEvent(message.data, ownUserId)
      : null

/** What stands where a deleted message was. */
export const deletedLine = (message: Pick<LocalMessage, 'own' | 'fromName'>) =>
  `${message.own ? 'You' : message.fromName} deleted a message`

/** What a message of files alone is called where there is only room for a line. */
export const filesLabel = (count: number) => (count === 1 ? '1 file' : `${count} files`)

/** What is left of a message once its author has deleted it. */
export const asDeleted = (message: LocalMessage): LocalMessage => {
  const { data: _data, attachments: _attachments, replyTo: _replyTo, reactions: _reactions, ...kept } = message
  return { ...kept, kind: 'deleted', text: '' }
}

/** What a message answering this one shows of it (as the server cuts it). */
export const quoteOf = (message: LocalMessage & { id: string }): Quote => ({
  id: message.id,
  from: message.from,
  fromName: message.fromName,
  text: previewOf(message.text),
  ...(message.attachments?.length ? { attachments: message.attachments.length } : {}),
})

/** A quote of a message that has been deleted: who wrote it, and none of its words. */
export const asDeletedQuote = (quote: Quote): Quote =>
  quote.missing !== undefined ? quote : { id: quote.id, from: quote.from, fromName: quote.fromName, text: null, missing: 'deleted' }

/** The words standing for a quoted message. */
export const quoteLine = (quote: Quote) =>
  quote.missing === 'deleted' ? 'Deleted message'
    : quote.missing === 'expired' ? 'Message no longer available'
    : quote.missing === 'unavailable' ? 'A message from before you joined'
      : quote.text !== null && quote.text !== '' ? quote.text
        : filesLabel(quote.attachments ?? 0)

export const UNCONFIRMED = 'Delivery unconfirmed: the connection was lost'

/** A message from the server — live (`arrivedAt` set) or from history (`null`). */
export const fromServer = (message: Message, ownUserId: string, arrivedAt: number | null): LocalMessage => {
  const own = message.from === ownUserId
  return {
    // The user's own messages keep the key they had while pending (their clientId).
    key: own && message.clientId !== null ? message.clientId : message.id,
    id: message.id,
    clientId: message.clientId,
    from: message.from,
    fromName: message.fromName,
    kind: message.kind,
    text: message.text ?? '',
    ...(message.data === undefined ? {} : { data: message.data }),
    ...(message.attachments === undefined ? {} : { attachments: message.attachments }),
    ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    ...(message.reactions === undefined ? {} : { reactions: message.reactions }),
    timestamp: message.timestamp,
    own,
    status: 'sent',
    arrivedAt,
  }
}

/** One person's reaction (or taking back of one) applied to the message it is about, if that is held and was said. */
export const withReactionTo = (messages: LocalMessage[], { id, userId, username, emoji }: ReactionPayload): LocalMessage[] => {
  const index = messages.findIndex(message => message.id === id && isSaid(message))
  if (index === -1) return messages
  const { reactions, ...rest } = messages[index]
  const next = withReaction(reactions, { userId, username, emoji })
  if (sameReactions(reactions, next)) return messages
  return messages.with(index, next === undefined ? rest : { ...rest, reactions: next })
}

const byTimeThenId = (a: LocalMessage, b: LocalMessage) =>
  a.timestamp - b.timestamp || (a.id ?? '').localeCompare(b.id ?? '')

/**
 * Merges server-confirmed messages into a conversation. Never appends or replaces blindly:
 *
 * - confirmed messages are unique by server id, so a message received live and then again
 *   in history appears once (and one that is already there keeps its place and its key);
 * - `heardLive`, the reactions heard of since this connection began, hold against whatever a
 *   page says of the same message and person: the page may have been read before them;
 * - the user's unconfirmed messages (pending or failed, no server id yet) are kept, after
 *   the confirmed ones — unless a confirmed message carries the same clientId, in which
 *   case that local item *is* that message and the confirmed one takes its place. That is
 *   what rescues a send whose acknowledgement was lost.
 */
export const mergeConfirmed = (existing: LocalMessage[], incoming: LocalMessage[], heardLive: ReactionPayload[] = []): LocalMessage[] => {
  const confirmed = new Map<string, LocalMessage>()
  for (const message of existing) {
    if (message.id !== null) confirmed.set(message.id, message)
  }
  for (const message of incoming) {
    if (message.id === null) continue
    const held = confirmed.get(message.id)
    // A copy from history must not replace one that arrived live: it would lose `arrivedAt`.
    if (held === undefined || message.arrivedAt !== null) confirmed.set(message.id, message)
    // But it knows what happened to the message while this page was not connected: that it
    // was deleted, who reacted to it since, and whether what it answers is still there.
    // (A page can also be older than what is held — read before something that has since
    // been heard of live. So nothing deleted comes back from one; and the reactions
    // `heardLive` since this connection began are put back over it, below.)
    else if (message.kind === 'deleted') {
      if (held.kind !== 'deleted') confirmed.set(message.id, asDeleted(held))
    } else if (held.kind !== 'deleted') {
      const quote = message.replyTo?.missing !== undefined && held.replyTo?.missing === undefined ? message.replyTo : held.replyTo
      if (sameReactions(held.reactions, message.reactions) && quote === held.replyTo) continue
      const { reactions: _reactions, replyTo: _replyTo, ...rest } = held
      confirmed.set(message.id, {
        ...rest,
        ...(quote === undefined ? {} : { replyTo: quote }),
        ...(message.reactions === undefined ? {} : { reactions: message.reactions }),
      })
    }
  }

  const confirmedClientIds = new Set<string>()
  for (const message of confirmed.values()) {
    if (message.clientId !== null) confirmedClientIds.add(message.clientId)
  }

  const unconfirmed = existing.filter(
    message => message.id === null && !(message.clientId !== null && confirmedClientIds.has(message.clientId)),
  )

  return [...heardLive.reduce(withReactionTo, [...confirmed.values()].sort(byTimeThenId)), ...unconfirmed]
}
