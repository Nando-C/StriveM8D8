import { createHash } from 'node:crypto'
import { conversationViewFor, isMuted, joinedBefore } from '../conversations.js'
import { Conversation } from '../models/conversation.js'
import { Identity } from '../models/identity.js'
import { Message } from '../models/message.js'
import { PushSubscription } from '../models/pushSubscription.js'
import { Session } from '../models/session.js'
import { afterPosition, positionOf } from '../positions.js'
import { isDatabaseReady } from '../db.js'
import { createPushSender, isPushEndpoint, isPushKey } from '../push.js'
import { MAX_CONVERSATION_ID_LENGTH, UNKNOWN_CONVERSATION, answering, isNonEmptyString, isObject, refuse } from './validation.js'

// Notifications: which browsers have asked for them (accounts only — a subscription
// belongs to a device session), when a message is worth one, and muting a conversation.
// What actually sends a push is `sender` (../push.js); tests put their own in its place.

// Per socket.
const RATE_LIMITS = {
    subscription: { limit: 10, windowMs: 60_000 },
    // Each one makes this server call a push service.
    test: { limit: 3, windowMs: 60_000 },
    mute: { limit: 20, windowMs: 10_000 },
}

const PUSH_OFF = 'Notifications are off on this server'
const ACCOUNTS_ONLY = 'Only for accounts'
const INVALID_SUBSCRIPTION = 'Invalid subscription'
const NOT_SUBSCRIBED = 'Notifications are not on for this device'
const INVALID_REQUEST = 'Invalid request'

const PREVIEW_LENGTH = 120
/** The longest a conversation can be muted for a while: a week. Longer is "until I say". */
const MAX_MUTE_MINUTES = 7 * 24 * 60
const HOUR = 60 * 60_000
/** How long a push service keeps a notification for a device it cannot reach. */
const DEFAULT_TTL_SECONDS = 24 * 60 * 60

/** The subscription a request carries, with exactly the fields that are kept — or a refusal. */
const subscriptionIn = payload => {
    const given = payload.subscription
    if (!isObject(given) || !isPushEndpoint(given.endpoint) || !isObject(given.keys)) refuse(INVALID_SUBSCRIPTION)
    const { p256dh, auth } = given.keys
    // (As a browser gives them: 65 and 16 bytes.)
    if (!isPushKey(p256dh, 65) || !isPushKey(auth, 16)) refuse(INVALID_SUBSCRIPTION)
    return { endpoint: given.endpoint, keys: { p256dh, auth } }
}

/**
 * Whether one member of a conversation is sent a push for a message — the one place that
 * decides it. `member` is their entry in the conversation; `status` what they have chosen
 * to show; `looking` whether any device of theirs has the app in front of someone;
 * `subscriptions` how many browsers of theirs have asked for notifications.
 *
 * Only for something that was said (not what happened to a group, not a call's line),
 * by someone else, after they joined; not while they ask not to be disturbed, have
 * muted the conversation, or are looking at the app anyway.
 */
export const wantsPush = ({ member, authorId, kind, position, status = 'online', looking = false, subscriptions = 0, now = Date.now() }) =>
    kind === 'text' &&
    subscriptions > 0 &&
    member.userId !== authorId &&
    member.gone !== true &&
    joinedBefore(member, position) &&
    status !== 'dnd' &&
    !isMuted(member, now) &&
    !looking

const clipped = text => {
    const symbols = [...text]
    return symbols.length > PREVIEW_LENGTH ? `${symbols.slice(0, PREVIEW_LENGTH - 1).join('')}…` : text
}

// The line under the title: what was written, or what kind of thing was sent instead.
const bodyOf = message => {
    const text = String(message.text ?? '').trim().replace(/\s+/g, ' ')
    if (text !== '') return clipped(text)
    const files = message.attachments ?? []
    if (files.length > 1) return `${files.length} files`
    const type = String(files[0]?.type ?? '')
    return type.startsWith('image/') ? 'Photo' : type.startsWith('video/') ? 'Video' : 'File'
}

/**
 * What a push for a message carries: `{ conversationId, messageId, title, body, tag }`. Between two
 * people the title is who wrote; in a group it is the group, and the line begins with
 * who. `tag` is the conversation, so its notifications replace one another.
 */
export const notificationOf = (conversation, message) => {
    const body = bodyOf(message)
    const group = conversation.kind === 'group'
    return {
        conversationId: conversation._id,
        messageId: message._id.toString(),
        title: group ? conversation.name : message.fromName,
        body: group ? clipped(`${message.fromName}: ${body}`) : body,
        tag: conversation._id,
    }
}

// What a push service files a notification under: a newer one for the same conversation
// replaces one still waiting for a device that is out of reach. (At most 32 characters.)
const topicOf = conversationId => createHash('sha256').update(conversationId).digest('base64url').slice(0, 32)

/** What takes the place of the notification of a message that has been deleted (`message`: as it was). */
const withdrawalOf = (conversation, message) =>
    ({ ...notificationOf(conversation, { ...message, text: 'Message deleted', attachments: [] }), withdrawn: true })

// "Send a test notification": `test` — it is shown whether or not the app is in front.
const TEST_NOTIFICATION = { title: 'Strive Chat', body: 'Notifications are working on this device.', tag: 'test', test: true }

export const createPushHandlers = ({ presence, settings, rateLimiter }) => {
    const allowed = rateLimiter.perSocket(RATE_LIMITS)
    // On where the deployment has a key pair to sign with. (Tests put a sender of their own in.)
    const enabled = settings.vapid !== null
    const sender = enabled ? settings.pushSender ?? createPushSender(settings.vapid) : null
    const ttlSeconds = settings.messageTtlHours > 0
        ? Math.min(DEFAULT_TTL_SECONDS, Math.ceil(settings.messageTtlHours * 3600))
        : DEFAULT_TTL_SECONDS

    // The pushes of a message that are on their way, by the message's id.
    const sending = new Map()

    // Sends one push to one browser, and keeps the record of that browser true: a
    // subscription its push service no longer knows is deleted. Never throws.
    const sendTo = async (subscription, payload, options) => {
        const result = await sender({ endpoint: subscription.endpoint, keys: subscription.keys }, payload, options)
        try {
            if (result.gone) {
                await PushSubscription.deleteOne({ _id: subscription._id })
            } else if (!result.ok) {
                console.error("a push was not taken:", result.status ?? 'no answer')
            } else if (!subscription.lastSuccessAt || Date.now() - new Date(subscription.lastSuccessAt).getTime() > HOUR) {
                await PushSubscription.updateOne({ _id: subscription._id }, { lastSuccessAt: new Date() })
            }
        } catch (error) {
            console.error("failed to record a push:", error.name)
        }
        return result
    }

    /**
     * A message has been saved and delivered: whoever in the conversation should hear of
     * it and is not looking is sent a push. Not part of sending the message — it is never
     * waited for, and never fails it.
     */
    const notify = async (conversation, message) => {
        if (!enabled || message.kind !== 'text') return
        try {
            const position = positionOf(message)
            const wants = (member, { status, subscriptions }) => wantsPush({
                member, authorId: message.from, kind: message.kind, position, status, subscriptions,
                looking: presence.isLooking(member.userId),
            })
            // First, what needs no database: between two people writing to each other
            // — most messages — the other is looking, and that is the end of it.
            const connectedStatus = member => presence.users.get(member.userId)?.status ?? 'online'
            const possible = conversation.members.filter(member => wants(member, { status: connectedStatus(member), subscriptions: 1 }))
            if (possible.length === 0) return
            const subscriptions = await PushSubscription.find({ userId: { $in: possible.map(member => member.userId) } }).lean()
            if (subscriptions.length === 0) return
            const byUser = Map.groupBy(subscriptions, subscription => subscription.userId)

            // What each has chosen to show: for someone connected, the copy that is kept
            // up to date; for anyone else, what is stored.
            const away = [...byUser.keys()].filter(userId => !presence.users.has(userId))
            const stored = away.length === 0 ? [] : await Identity.find({ userId: { $in: away } }, { userId: 1, status: 1 }).lean()
            const statusOf = userId =>
                presence.users.get(userId)?.status ?? stored.find(identity => identity.userId === userId)?.status ?? 'online'

            // (Nothing is waited for between asking who is looking and deciding.)
            const wanted = possible.filter(member => wants(member, {
                status: statusOf(member.userId), subscriptions: byUser.get(member.userId)?.length ?? 0,
            }))
            if (wanted.length === 0) return
            // Who was told is kept with the message: they are told again if it is deleted.
            const kept = await Message.updateOne({ _id: message._id, kind: 'text' }, { $set: { pushedTo: wanted.map(member => member.userId) } })
            // Deleted already (or gone): its words are not sent anywhere now.
            if (kept.matchedCount === 0) return
            const payload = notificationOf(conversation, message)
            const options = { ttlSeconds, urgency: 'high', topic: topicOf(conversation._id) }
            const sends = Promise.all(wanted.flatMap(member => byUser.get(member.userId).map(subscription => sendTo(subscription, payload, options))))
            // (Known while they are on their way: a withdrawal must not get there first.)
            const id = message._id.toString()
            sending.set(id, sends)
            await sends.finally(() => sending.delete(id))
        } catch (error) {
            console.error("failed to send push notifications:", error.name)
        }
    }

    /**
     * A message has been deleted (`message` is what it was): whoever was sent a
     * notification of it is sent another that takes its place — on a device that has it
     * on screen, and at the push service for one still out of reach — so that words
     * taken back do not turn up on a lock screen. Only where it would still be the one
     * showing: a later message's notification has replaced it already.
     */
    const withdraw = async (conversation, message) => {
        if (!enabled || !(message.pushedTo?.length > 0)) return
        try {
            // What is being withdrawn has to have arrived: the later of two pushes for a
            // conversation is the one that stays.
            await sending.get(message._id.toString())
            const members = new Set(conversation.members.map(member => member.userId))
            const toldSince = new Set(await Message.distinct('pushedTo', {
                conversationKey: conversation._id, pushedTo: { $in: message.pushedTo }, ...afterPosition(positionOf(message)),
            }))
            const userIds = message.pushedTo.filter(userId => members.has(userId) && !toldSince.has(userId))
            if (userIds.length === 0) return
            const subscriptions = await PushSubscription.find({ userId: { $in: userIds } }).lean()
            const payload = withdrawalOf(conversation, message)
            const options = { ttlSeconds, urgency: 'normal', topic: topicOf(conversation._id) }
            await Promise.all(subscriptions.map(subscription => sendTo(subscription, payload, options)))
        } catch (error) {
            console.error("failed to withdraw push notifications:", error.name)
        }
    }

    // The device session a request comes from: what a subscription belongs to.
    const sessionOf = (user, socket) => {
        const sessionId = user.kind === 'account' ? user.sockets.get(socket.id)?.deviceSessionId ?? null : null
        if (sessionId === null) refuse(ACCOUNTS_ONLY)
        return sessionId
    }

    const subscribe = async ({ socket, user, payload }) => {
        const sessionId = sessionOf(user, socket)
        const { endpoint, keys } = subscriptionIn(payload)
        // A browser has one address, whoever is signed in on it: it is this device's now.
        const store = () => PushSubscription.updateOne(
            { endpoint }, { $set: { userId: user.userId, sessionId, keys }, $setOnInsert: { createdAt: new Date() } }, { upsert: true },
        )
        // (Two tabs of one browser say the same thing at the same moment: both try to
        // add it, one finds it has just been added — and then has only to update it.)
        await store().catch(error => {
            if (error?.code !== 11000) throw error
            return store()
        })
        // And a device has one browser: an address it had before is of no use any more.
        await PushSubscription.deleteMany({ sessionId, endpoint: { $ne: endpoint } })
        // The device was signed out while that was being stored: nothing of it is kept.
        // (Its session is asked for, not its connection: a connection that merely dropped
        // meanwhile is still that device, and wants its notifications.)
        if (presence.bySocket.get(socket.id) !== user && !(await Session.exists({ _id: sessionId }))) {
            await PushSubscription.deleteMany({ sessionId })
        }
        return {}
    }

    const unsubscribe = async ({ user, payload }) => {
        if (!isPushEndpoint(payload.endpoint)) refuse(INVALID_SUBSCRIPTION)
        await PushSubscription.deleteOne({ userId: user.userId, endpoint: payload.endpoint })
        return {}
    }

    // "Send a test notification": to the device that asks, whether or not it is looking.
    const test = async ({ socket, user }) => {
        const subscription = await PushSubscription.findOne({ sessionId: sessionOf(user, socket), userId: user.userId }).lean()
        if (!subscription) refuse(NOT_SUBSCRIBED, { expired: true })
        const result = await sendTo(subscription, TEST_NOTIFICATION, { ttlSeconds: 60, urgency: 'high' })
        if (result.gone) refuse(NOT_SUBSCRIBED, { expired: true })
        if (!result.ok) refuse('The notification could not be sent — try again in a moment')
        return {}
    }

    // Muting: no notifications from one conversation, for a while or until told otherwise.
    // Nothing else changes — its messages arrive and count as unread like any others.
    const mute = async ({ user, payload }) => {
        const { conversationId, mute: muted, forMinutes = null } = payload
        if (!isNonEmptyString(conversationId, MAX_CONVERSATION_ID_LENGTH) || typeof muted !== 'boolean') refuse(INVALID_REQUEST)
        if (forMinutes !== null && !(Number.isInteger(forMinutes) && forMinutes >= 1 && forMinutes <= MAX_MUTE_MINUTES)) refuse(INVALID_REQUEST)

        const until = muted && forMinutes !== null ? new Date(Date.now() + forMinutes * 60_000) : null
        const change = !muted
            ? { $unset: { 'members.$.muted': 1, 'members.$.mutedUntil': 1 } }
            : until === null
                ? { $set: { 'members.$.muted': true }, $unset: { 'members.$.mutedUntil': 1 } }
                : { $set: { 'members.$.muted': true, 'members.$.mutedUntil': until } }
        // (Who may: decided by the stored members, in the same operation.)
        const updated = await Conversation.findOneAndUpdate(
            { _id: conversationId, 'members.userId': user.userId }, change, { returnDocument: 'after' },
        ).lean()
        if (!updated) refuse(UNKNOWN_CONVERSATION)
        // Every device of theirs shows it, this one included.
        presence.tell([user.userId], 'conversationUpdated', { conversation: await conversationViewFor(updated, user.userId) })
        return {}
    }

    const registerOn = socket => {
        const forPush = answering({ presence, allowed, unavailable: () => (enabled ? null : PUSH_OFF) })(socket)
        forPush('push:subscribe', 'subscription', subscribe)
        forPush('push:unsubscribe', 'subscription', unsubscribe)
        forPush('push:test', 'test', test)
        answering({ presence, allowed })(socket)('muteConversation', 'mute', mute)
    }

    /** Device sessions have ended (signed out, revoked, trimmed): their subscriptions go with them. */
    const sessionsEnded = sessionIds => PushSubscription.deleteMany({ sessionId: { $in: sessionIds } })

    const identityRemoved = userId => PushSubscription.deleteMany({ userId })

    /**
     * Housekeeping: a device session unused for a month is removed by the database
     * itself, which tells nobody. Subscriptions whose session is gone are deleted here.
     */
    const sweep = async () => {
        if (!isDatabaseReady()) return 0
        const sessionIds = await PushSubscription.distinct('sessionId')
        if (sessionIds.length === 0) return 0
        const alive = new Set((await Session.find({ _id: { $in: sessionIds } }, { _id: 1 }).lean()).map(session => session._id.toString()))
        const dead = sessionIds.filter(sessionId => !alive.has(sessionId))
        if (dead.length === 0) return 0
        return (await PushSubscription.deleteMany({ sessionId: { $in: dead } })).deletedCount
    }

    return { registerOn, notify, withdraw, sessionsEnded, identityRemoved, sweep }
}
