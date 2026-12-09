import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { isMuted } from '../src/conversations.js'
import { Conversation } from '../src/models/conversation.js'
import { Message } from '../src/models/message.js'
import { PushSubscription } from '../src/models/pushSubscription.js'
import { Session } from '../src/models/session.js'
import { isPushEndpoint } from '../src/push.js'
import { settingsFromEnv } from '../src/settings.js'
import { callNotificationOf, mentions, notificationOf, wantsPush } from '../src/sockets/push.js'
import {
    PASSWORD, acknowledging, ask, connectTestDatabase, disconnectTestDatabase, dm, getJson, join, login, messageTo,
    nextEvent, onlineUsers, record, register, send, settle, startApp,
} from './helpers.js'

let app
/** Every push the app asked to have sent: { endpoint, payload, options }. */
let pushed
/** What the push service answers, one per push; `{ ok: true }` once these run out. */
let answers

beforeAll(connectTestDatabase)
afterAll(disconnectTestDatabase)
afterEach(async () => {
    vi.restoreAllMocks()
    // (Some of what is tested here needs no app at all.)
    await app?.stop()
    app = undefined
})

// (Any three values will do: nothing here signs anything.)
const VAPID = { publicKey: 'the-public-key', privateKey: 'the-private-key', subject: 'https://chat.example' }

// An app with push notifications on, whose pushes go nowhere but into `pushed`.
const start = async (options = {}) => {
    pushed = []
    answers = []
    app = await startApp({
        vapid: VAPID,
        pushSender: async (subscription, payload, pushOptions) => {
            pushed.push({ endpoint: subscription.endpoint, keys: subscription.keys, payload, options: pushOptions })
            return answers.shift() ?? { ok: true }
        },
        ...options,
    })
    return app
}

const account = async name => {
    const socket = acknowledging(await app.client())
    const registered = await register(socket, name)
    if (!registered.ok) throw new Error(`could not register ${name}: ${registered.message}`)
    return { socket, session: registered.session, ...await login(socket, { session: registered.session }) }
}
const device = async person => {
    const socket = acknowledging(await app.client())
    const session = await login(socket, { username: person.username, password: PASSWORD })
    if (!session.ok) throw new Error(`could not sign in again: ${session.message}`)
    return socket
}
const guest = async name => {
    const person = await join(app, name)
    acknowledging(person.socket)
    return person
}

/** What a browser hands over when it subscribes: an address at a push service, and two keys. */
const browser = number => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/browser-${number}`,
    keys: { p256dh: Buffer.alloc(65, number).toString('base64url'), auth: Buffer.alloc(16, number).toString('base64url') },
})
const subscribe = (socket, subscription = browser(1)) => ask(socket, 'push:subscribe', { subscription })
const lookAway = socket => ask(socket, 'setAttention', { visible: false })
const stored = () => PushSubscription.find({}).sort({ endpoint: 1 }).lean()
const endpoints = async () => (await stored()).map(subscription => subscription.endpoint)

/** Someone with an account who has asked for notifications and is not looking at the app. */
const subscriber = async (name, number = 1) => {
    const person = await account(name)
    expect(await subscribe(person.socket, browser(number))).toEqual({ ok: true })
    await lookAway(person.socket)
    return person
}

/** Waits until `count` pushes have been asked for — and checks no more follow. */
const pushes = async count => {
    await vi.waitFor(() => expect(pushed.length).toBeGreaterThanOrEqual(count))
    await settle()
    expect(pushed).toHaveLength(count)
    return pushed
}

const position = (ts, id = 'a'.repeat(24)) => ({ ts, id })

describe('whether a member is sent a push', () => {
    const member = { userId: 'bob', username: 'bob' }
    const base = { member, authorId: 'alice', kind: 'text', position: position(100), status: 'online', looking: false, subscriptions: 1, now: 1000 }

    it('is yes for something said by someone else to a member who has asked and is not looking', () => {
        expect(wantsPush(base)).toBe(true)
    })

    it.each([
        ['their own message', { authorId: 'bob' }],
        ['someone with no browser subscribed', { subscriptions: 0 }],
        ['someone looking at the app', { looking: true }],
        ['someone who asked not to be disturbed', { status: 'dnd' }],
        ['a line about the group', { kind: 'system' }],
        ['a line a call left', { kind: 'call' }],
        ['what is left of a deleted message', { kind: 'deleted' }],
        ['a muted conversation', { member: { ...member, muted: true } }],
        ['a conversation muted for a while yet', { member: { ...member, muted: true, mutedUntil: new Date(1001) } }],
        ['a message from before they joined', { member: { ...member, joinedAfter: position(200) } }],
        ['the very message that added them', { member: { ...member, joinedAfter: position(100) } }],
        ['someone whose identity is gone', { member: { ...member, gone: true } }],
    ])('is no for %s', (_what, change) => {
        expect(wantsPush({ ...base, ...change })).toBe(false)
    })

    it.each([
        ['away', { status: 'away' }],
        ['invisible', { status: 'invisible' }],
        ['in a conversation whose mute has run out', { member: { ...member, muted: true, mutedUntil: new Date(1000) } }],
        ['in a group they joined before the message', { member: { ...member, joinedAfter: position(99) } }],
        ['subscribed on several browsers', { subscriptions: 3 }],
    ])('is still yes for someone %s', (_what, change) => {
        expect(wantsPush({ ...base, ...change })).toBe(true)
    })

    it('reads a mute the same way wherever it is asked', () => {
        expect(isMuted({ muted: true }, 5)).toBe(true)
        expect(isMuted({ muted: true, mutedUntil: new Date(6) }, 5)).toBe(true)
        expect(isMuted({ muted: true, mutedUntil: new Date(5) }, 5)).toBe(false)
        expect(isMuted({ mutedUntil: new Date(6) }, 5)).toBe(false)
        expect(isMuted({}, 5)).toBe(false)
        expect(isMuted(null, 5)).toBe(false)
    })
})

describe('what a push says', () => {
    const direct = { _id: 'dm:a::b', kind: 'direct' }
    const group = { _id: 'group-1', kind: 'group', name: 'Trip' }
    const said = (text, attachments) => ({ _id: 'm'.repeat(24), fromName: 'alice', text, attachments })

    it('names the sender between two people, and the group and the sender in a group', () => {
        expect(notificationOf(direct, said('hello  there\nbob'))).toEqual({
            conversationId: 'dm:a::b', messageId: 'm'.repeat(24), title: 'alice', body: 'hello there bob', tag: 'dm:a::b',
        })
        expect(notificationOf(group, said('hello'))).toEqual({
            conversationId: 'group-1', messageId: 'm'.repeat(24), title: 'Trip', body: 'alice: hello', tag: 'group-1',
        })
    })

    it('carries at most 120 characters of the message, cut between characters', () => {
        const { body } = notificationOf(direct, said('😀'.repeat(200)))
        expect([...body]).toHaveLength(120)
        expect(body.endsWith('😀…')).toBe(true)
        expect([...notificationOf(group, said('x'.repeat(500))).body]).toHaveLength(120)
        expect(notificationOf(direct, said('y'.repeat(120))).body).toBe('y'.repeat(120))
    })

    it.each([
        ['image/png', 'Photo'],
        ['video/mp4', 'Video'],
        ['application/pdf', 'File'],
        ['audio/mpeg', 'File'],
    ])('says what was sent when a %s comes without words', (type, word) => {
        expect(notificationOf(direct, said('', [{ type }])).body).toBe(word)
        expect(notificationOf(group, said('', [{ type }])).body).toBe(`alice: ${word}`)
    })

    it('counts several files, and prefers the words when there are any', () => {
        expect(notificationOf(direct, said('', [{ type: 'image/png' }, { type: 'image/png' }])).body).toBe('2 files')
        expect(notificationOf(direct, said('look', [{ type: 'image/png' }])).body).toBe('look')
    })
})

describe('the address of a subscription', () => {
    it.each([
        'https://fcm.googleapis.com/fcm/send/abc',
        'https://updates.push.services.mozilla.com/wpush/v2/abc',
        'https://wns2-par02p.notify.windows.com/w/?token=abc',
        'https://web.push.apple.com/abc',
        'https://jmt17.google.com/fcm/send/abc:def',
    ])('may be at a push service: %s', endpoint => {
        expect(isPushEndpoint(endpoint)).toBe(true)
    })

    it.each([
        ['plain http', 'http://fcm.googleapis.com/fcm/send/abc'],
        ['another host', 'https://example.com/push'],
        ['this machine', 'https://localhost/push'],
        ['an address inside the network', 'https://10.0.0.5/push'],
        ['a host that only ends like one', 'https://evilfcm.googleapis.com.example.com/x'],
        ['a host that only begins like one', 'https://fcm.googleapis.com.example.org/x'],
        ['a lookalike of a wildcard host', 'https://notify.windows.com.example.org/x'],
        ['a lookalike of the other Google host', 'https://jmt17.google.com.example.org/fcm/send/abc'],
        ['another Google host', 'https://docs.google.com/fcm/send/abc'],
        ['another port', 'https://fcm.googleapis.com:8443/fcm/send/abc'],
        ['credentials in it', 'https://user:pass@fcm.googleapis.com/fcm/send/abc'],
        ['something that is not an address', 'not a url'],
        ['something that is not text', { $ne: '' }],
        ['one too long to be real', `https://fcm.googleapis.com/${'a'.repeat(1000)}`],
    ])('may not be %s', (_what, endpoint) => {
        expect(isPushEndpoint(endpoint)).toBe(false)
    })
})

describe('the settings', () => {
    const PUBLIC = Buffer.alloc(65, 4).toString('base64url')
    const PRIVATE = Buffer.alloc(32, 7).toString('base64url')
    const read = env => {
        const warnings = []
        return { settings: settingsFromEnv(env, warning => warnings.push(warning)), warnings }
    }

    it('turn push on with a key pair and an address, and say nothing', () => {
        const { settings, warnings } = read({ VAPID_PUBLIC_KEY: PUBLIC, VAPID_PRIVATE_KEY: PRIVATE, VAPID_SUBJECT: ' https://chat.example ' })

        expect(settings.vapid).toEqual({ publicKey: PUBLIC, privateKey: PRIVATE, subject: 'https://chat.example' })
        expect(warnings).toEqual([])
    })

    it('leave push off, silently, when nothing is set', () => {
        const { settings, warnings } = read({})

        expect(settings.vapid).toBeUndefined()
        expect(warnings).toEqual([])
    })

    it.each([
        ['half a pair', { VAPID_PUBLIC_KEY: PUBLIC, VAPID_SUBJECT: 'https://chat.example' }],
        ['keys the wrong way round', { VAPID_PUBLIC_KEY: PRIVATE, VAPID_PRIVATE_KEY: PUBLIC, VAPID_SUBJECT: 'https://chat.example' }],
        ['a key that is not base64', { VAPID_PUBLIC_KEY: 'not a key!', VAPID_PRIVATE_KEY: PRIVATE, VAPID_SUBJECT: 'https://chat.example' }],
        ['an email address for a subject', { VAPID_PUBLIC_KEY: PUBLIC, VAPID_PRIVATE_KEY: PRIVATE, VAPID_SUBJECT: 'mailto:someone@chat.example' }],
        ['no subject', { VAPID_PUBLIC_KEY: PUBLIC, VAPID_PRIVATE_KEY: PRIVATE }],
    ])('leave push off for %s, and say which setting — never its value', (_what, env) => {
        const { settings, warnings } = read(env)

        expect(settings.vapid).toBeUndefined()
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toMatch(/VAPID_/)
        for (const value of Object.values(env)) expect(warnings[0]).not.toContain(value)
    })
})

describe('GET /config', () => {
    it('gives the public key where push is on, and never the private one', async () => {
        await start()

        const { body } = await getJson(`${app.url}/config`)

        expect(body).toMatchObject({ push: true, vapidPublicKey: 'the-public-key' })
        expect(JSON.stringify(body)).not.toContain('the-private-key')
    })
})

describe('subscribing a browser', () => {
    it('stores it for the device of the account that asked', async () => {
        await start()
        const alice = await account('alice')

        expect(await subscribe(alice.socket)).toEqual({ ok: true })

        const [subscription] = await stored()
        expect(subscription).toMatchObject({ userId: alice.userId, ...browser(1) })
        expect(await Session.exists({ _id: subscription.sessionId, userId: alice.userId })).not.toBeNull()
    })

    it('is for accounts: a guest has no device to notify', async () => {
        await start()
        const guestSocket = (await guest('gus')).socket

        expect(await subscribe(guestSocket)).toEqual({ ok: false, message: 'Only for accounts' })
        expect(await ask(guestSocket, 'push:test')).toEqual({ ok: false, message: 'Only for accounts' })
        expect(await stored()).toEqual([])
    })

    it('is refused to someone who is not logged in', async () => {
        await start()

        expect(await subscribe(await app.client())).toEqual({ ok: false, message: 'Not logged in' })
    })

    it('is refused where the server has no key pair', async () => {
        app = await startApp()
        const alice = await account('alice')

        const off = { ok: false, message: 'Notifications are off on this server' }
        expect(await subscribe(alice.socket)).toEqual(off)
        expect(await ask(alice.socket, 'push:unsubscribe', { endpoint: browser(1).endpoint })).toEqual(off)
        expect(await ask(alice.socket, 'push:test')).toEqual(off)
        expect((await getJson(`${app.url}/config`)).body.push).toBe(false)
    })

    it.each([
        ['nothing', undefined],
        ['text', 'https://fcm.googleapis.com/fcm/send/abc'],
        ['an address that is not a push service', { ...browser(1), endpoint: 'https://example.com/push' }],
        ['an address on this machine', { ...browser(1), endpoint: 'http://127.0.0.1:27017/' }],
        ['no keys', { endpoint: browser(1).endpoint }],
        ['a key of the wrong length', { ...browser(1), keys: { ...browser(1).keys, auth: 'c2hvcnQ' } }],
        ['a key that is not text', { ...browser(1), keys: { ...browser(1).keys, p256dh: { $ne: '' } } }],
    ])('refuses %s for a subscription', async (_what, subscription) => {
        await start()
        const alice = await account('alice')

        expect(await ask(alice.socket, 'push:subscribe', { subscription })).toEqual({ ok: false, message: 'Invalid subscription' })
        expect(await stored()).toEqual([])
    })

    it('keeps only the keys and the address, whatever else was sent', async () => {
        await start()
        const alice = await account('alice')

        await ask(alice.socket, 'push:subscribe', {
            subscription: { ...browser(1), userId: 'someone-else', expirationTime: 5, keys: { ...browser(1).keys, extra: 'x' } },
        })

        const [subscription] = await stored()
        expect(subscription.userId).toBe(alice.userId)
        expect(subscription.keys).toEqual(browser(1).keys)
        expect(subscription).not.toHaveProperty('expirationTime')
    })

    it('keeps one per device: a new address replaces the old, the same one is stored once', async () => {
        await start()
        const alice = await account('alice')

        await subscribe(alice.socket, browser(1))
        await subscribe(alice.socket, browser(1))
        expect(await endpoints()).toEqual([browser(1).endpoint])

        await subscribe(alice.socket, browser(2))
        expect(await endpoints()).toEqual([browser(2).endpoint])
    })

    it('hands a browser over to whoever signs in on it next', async () => {
        await start()
        const alice = await subscriber('alice')
        const bob = await subscriber('bob')

        // (The same browser: alice's subscription is bob's now.)
        const all = await stored()
        expect(all).toHaveLength(1)
        expect(all[0].userId).toBe(bob.userId)

        await send(bob.socket, messageTo(dm(alice, bob)))
        await pushes(0)
    })

    it('is undone by unsubscribing — one’s own only', async () => {
        await start()
        const alice = await subscriber('alice', 1)
        const bob = await subscriber('bob', 2)

        expect(await ask(bob.socket, 'push:unsubscribe', { endpoint: browser(1).endpoint })).toEqual({ ok: true })
        expect(await endpoints()).toHaveLength(2)

        expect(await ask(alice.socket, 'push:unsubscribe', { endpoint: browser(1).endpoint })).toEqual({ ok: true })
        expect(await endpoints()).toEqual([browser(2).endpoint])
        expect(await ask(alice.socket, 'push:unsubscribe', {})).toEqual({ ok: false, message: 'Invalid subscription' })
    })
})

describe('a message', () => {
    it('is pushed to someone who has asked and is not looking, with what it says', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        const conversationId = dm(alice, bob)

        expect((await send(alice.socket, messageTo(conversationId, 'are you there?'))).ok).toBe(true)

        const [push] = await pushes(1)
        expect(push).toMatchObject({ ...browser(1), payload: { conversationId, title: 'alice', body: 'are you there?', tag: conversationId } })
        expect(push.options).toMatchObject({ urgency: 'high', ttlSeconds: 24 * 3600 })
        expect(push.options.topic).toMatch(/^[A-Za-z0-9_-]{32}$/)
        expect((await stored())[0].lastSuccessAt).toBeInstanceOf(Date)
    })

    it('is pushed to someone who is not connected at all', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        bob.socket.close()
        await expect.poll(async () => (await onlineUsers(app)).map(user => user.username)).toEqual(['alice'])

        await send(alice.socket, messageTo(dm(alice, bob)))

        await pushes(1)
    })

    it('is pushed to every browser of theirs, and files the pushes of one conversation under one topic', async () => {
        await start()
        const alice = await guest('alice')
        const carol = await guest('carol')
        const bob = await subscriber('bob', 1)
        const phone = await device(bob)
        await subscribe(phone, browser(2))
        await lookAway(phone)

        await send(alice.socket, messageTo(dm(alice, bob), 'one'))
        await pushes(2)
        await send(alice.socket, messageTo(dm(alice, bob), 'two'))
        await pushes(4)
        await send(carol.socket, messageTo(dm(carol, bob), 'three'))
        await pushes(6)

        expect(pushed.map(push => push.endpoint).sort()).toEqual([1, 2, 1, 2, 1, 2].map(number => browser(number).endpoint).sort())
        const topics = pushed.map(push => push.options.topic)
        expect(new Set(topics.slice(0, 4)).size).toBe(1)
        expect(topics[4]).not.toBe(topics[0])
    })

    it('is not pushed while any device of theirs has the app in front of them', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob', 1)
        const laptop = await device(bob)
        // (A device that has just signed in counts as looking until it says otherwise.)

        await send(alice.socket, messageTo(dm(alice, bob), 'one'))
        await pushes(0)

        await lookAway(laptop)
        await send(alice.socket, messageTo(dm(alice, bob), 'two'))
        expect((await pushes(1))[0].payload.body).toBe('two')

        await ask(bob.socket, 'setAttention', { visible: true })
        await send(alice.socket, messageTo(dm(alice, bob), 'three'))
        await settle()
        expect(pushed).toHaveLength(1)
    })

    it('is never pushed to whoever wrote it', async () => {
        await start()
        const alice = await subscriber('alice', 1)
        const bob = await subscriber('bob', 2)

        await send(alice.socket, messageTo(dm(alice, bob)))

        expect((await pushes(1)).map(push => push.endpoint)).toEqual([browser(2).endpoint])
    })

    it('is not pushed to someone who asked not to be disturbed — connected or not', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        await ask(bob.socket, 'setStatus', { status: 'dnd' })

        await send(alice.socket, messageTo(dm(alice, bob), 'one'))
        await pushes(0)

        bob.socket.close()
        await expect.poll(async () => (await onlineUsers(app)).map(user => user.username)).toEqual(['alice'])
        await send(alice.socket, messageTo(dm(alice, bob), 'two'))
        await pushes(0)
    })

    it('is pushed to someone invisible, who is only hiding', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        await ask(bob.socket, 'setStatus', { status: 'invisible' })

        await send(alice.socket, messageTo(dm(alice, bob)))

        await pushes(1)
    })

    it('in a group is pushed under the group’s name — and what happens to the group is not pushed at all', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob', 1)
        const carol = await subscriber('carol', 2)

        const created = await ask(alice.socket, 'createGroup', { name: 'Trip', userIds: [bob.userId, carol.userId] })
        expect(created.ok).toBe(true)
        await ask(alice.socket, 'renameGroup', { conversationId: created.conversationId, name: 'Rome' })
        await pushes(0)

        await send(bob.socket, messageTo(created.conversationId, 'tickets booked'))

        const [push] = await pushes(1)
        expect(push.endpoint).toBe(browser(2).endpoint)
        expect(push.payload).toEqual({
            messageId: expect.stringMatching(/^[0-9a-f]{24}$/), conversationId: created.conversationId, title: 'Rome', body: 'bob: tickets booked', tag: created.conversationId,
        })
    })

    it('is sent whatever the push service does, and a failure is logged by its status alone', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
        answers.push({ ok: false, status: 500, gone: false })

        expect((await send(alice.socket, messageTo(dm(alice, bob)))).ok).toBe(true)

        await pushes(1)
        await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("a push was not taken:", 500))
        expect(JSON.stringify(logged.mock.calls)).not.toContain('browser-1')
        // (It is still theirs: the push service may be better tomorrow.)
        expect(await endpoints()).toEqual([browser(1).endpoint])
    })

    it('is sent even if sending a push blows up', async () => {
        await start({ pushSender: async () => { throw new Error('boom') } })
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
        const arrived = nextEvent(bob.socket, 'message')

        expect((await send(alice.socket, messageTo(dm(alice, bob), 'still here'))).ok).toBe(true)

        expect((await arrived).text).toBe('still here')
        await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("failed to send push notifications:", 'Error'))
    })

    it('forgets a browser its push service no longer knows', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        answers.push({ ok: false, status: 410, gone: true })

        await send(alice.socket, messageTo(dm(alice, bob), 'one'))
        await pushes(1)
        await vi.waitFor(async () => expect(await stored()).toEqual([]))

        await send(alice.socket, messageTo(dm(alice, bob), 'two'))
        await settle()
        expect(pushed).toHaveLength(1)
    })
})

describe('a subscription goes with its device', () => {
    it('when the device signs out', async () => {
        await start()
        const bob = await subscriber('bob', 1)
        const phone = await device(bob)
        await subscribe(phone, browser(2))

        expect(await ask(phone, 'logout')).toEqual({ ok: true })

        expect(await endpoints()).toEqual([browser(1).endpoint])
    })

    it('when the device is signed out from another one', async () => {
        await start()
        const bob = await subscriber('bob', 1)
        const phone = await device(bob)
        await subscribe(phone, browser(2))
        const { sessions } = await ask(bob.socket, 'listSessions')

        await ask(bob.socket, 'revokeSession', { id: sessions.find(session => !session.current).id })

        expect(await endpoints()).toEqual([browser(1).endpoint])
    })

    it('when the password changes: every other device’s', async () => {
        await start()
        const bob = await subscriber('bob', 1)
        const phone = await device(bob)
        await subscribe(phone, browser(2))

        expect((await ask(bob.socket, 'changePassword', { currentPassword: PASSWORD, newPassword: 'another long password' })).ok).toBe(true)

        expect(await endpoints()).toEqual([browser(1).endpoint])
    })

    it('when the account is deleted: all of them', async () => {
        await start()
        const bob = await subscriber('bob', 1)
        const phone = await device(bob)
        await subscribe(phone, browser(2))
        await subscriber('carol', 3)

        expect((await ask(bob.socket, 'deleteAccount', { password: PASSWORD })).ok).toBe(true)

        expect(await endpoints()).toEqual([browser(3).endpoint])
    })

    it('when its session lapsed unnoticed: at the next housekeeping', async () => {
        await start()
        const bob = await subscriber('bob', 1)
        await subscriber('carol', 2)
        const [subscription] = await stored()
        expect(await app.sweepPushSubscriptions()).toBe(0)
        // (As the database does by itself to a session unused for a month.)
        await Session.deleteOne({ _id: subscription.sessionId })

        expect(await app.sweepPushSubscriptions()).toBe(1)

        expect(await endpoints()).toEqual([browser(2).endpoint])
        expect(bob.socket.connected).toBe(true)
    })
})

describe('a test notification', () => {
    it('goes to the device that asked, and to no other — looking or not', async () => {
        await start()
        const bob = await account('bob')
        await subscribe(bob.socket, browser(1))
        const phone = await device(bob)
        await subscribe(phone, browser(2))

        expect(await ask(phone, 'push:test')).toEqual({ ok: true })

        const [push] = await pushes(1)
        expect(push.endpoint).toBe(browser(2).endpoint)
        expect(push.payload).toMatchObject({ title: 'Strive Chat', tag: 'test', test: true })
    })

    it('says so when this device is not subscribed, or no longer is', async () => {
        await start()
        const bob = await account('bob')
        const notOn = { ok: false, message: 'Notifications are not on for this device', expired: true }

        expect(await ask(bob.socket, 'push:test')).toEqual(notOn)

        await subscribe(bob.socket)
        answers.push({ ok: false, status: 410, gone: true })
        expect(await ask(bob.socket, 'push:test')).toEqual(notOn)
        expect(await stored()).toEqual([])
    })

    it('says so when the push service would not take it', async () => {
        await start()
        const bob = await account('bob')
        await subscribe(bob.socket)
        vi.spyOn(console, 'error').mockImplementation(() => {})
        answers.push({ ok: false, status: 503, gone: false })

        expect(await ask(bob.socket, 'push:test')).toEqual({ ok: false, message: 'The notification could not be sent — try again in a moment' })
        expect(await endpoints()).toHaveLength(1)
    })

    it('can be asked for only a few times a minute', async () => {
        await start()
        const bob = await account('bob')
        await subscribe(bob.socket)

        for (let index = 0; index < 3; index += 1) expect((await ask(bob.socket, 'push:test')).ok).toBe(true)
        expect(await ask(bob.socket, 'push:test')).toEqual({ ok: false, message: 'Too many requests, slow down' })
    })
})

describe('muting a conversation', () => {
    const mute = (socket, conversationId, extra = {}) => ask(socket, 'muteConversation', { conversationId, mute: true, ...extra })
    const ownEntry = (conversation, person) => conversation.members.find(member => member.userId === person.userId)

    // alice and bob, with one message between them.
    const talking = async () => {
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        const conversationId = dm(alice, bob)
        await send(alice.socket, messageTo(conversationId, 'first'))
        await pushes(1)
        return { alice, bob, conversationId }
    }

    it('stops its pushes until it is unmuted, and shows on every device of theirs — and to nobody else', async () => {
        await start()
        const { alice, bob, conversationId } = await talking()
        const phone = await device(bob)
        await lookAway(phone)
        const seenByAlice = record(alice.socket, 'conversationUpdated')
        const onPhone = nextEvent(phone, 'conversationUpdated')
        const onLaptop = nextEvent(bob.socket, 'conversationUpdated')

        expect(await mute(bob.socket, conversationId)).toEqual({ ok: true })

        for (const told of [await onPhone, await onLaptop]) {
            expect(ownEntry(told.conversation, bob).muted).toEqual({ until: null })
            expect(ownEntry(told.conversation, alice)).not.toHaveProperty('muted')
        }
        await send(alice.socket, messageTo(conversationId, 'second'))
        await settle()
        expect(pushed).toHaveLength(1)
        // (Nothing else changes: the message arrived, and is unread.)
        expect(seenByAlice.every(told => !JSON.stringify(told).includes('muted'))).toBe(true)

        // It is still muted after signing in again, and alice is told nothing of it.
        const tablet = acknowledging(await app.client())
        const again = await login(tablet, { username: 'bob', password: PASSWORD })
        await lookAway(tablet)
        expect(ownEntry(again.conversations[0], bob).muted).toEqual({ until: null })
        expect(again.conversations[0].unreadCount).toBe(2)
        const aliceAgain = await login(alice.socket, { username: 'alice' })
        expect(JSON.stringify(aliceAgain.conversations)).not.toContain('muted')

        expect(await ask(bob.socket, 'muteConversation', { conversationId, mute: false })).toEqual({ ok: true })
        await send(alice.socket, messageTo(conversationId, 'third'))
        expect((await pushes(2))[1].payload.body).toBe('third')
    })

    it('can be for a while: the server works out until when, and it ends by itself', async () => {
        await start()
        const { alice, bob, conversationId } = await talking()
        const told = nextEvent(bob.socket, 'conversationUpdated')
        const before = Date.now()

        expect(await mute(bob.socket, conversationId, { forMinutes: 60 })).toEqual({ ok: true })

        const { until } = ownEntry((await told).conversation, bob).muted
        expect(until).toBeGreaterThanOrEqual(before + 60 * 60_000)
        expect(until).toBeLessThanOrEqual(Date.now() + 60 * 60_000)

        // An hour later (as if: the time is moved back instead).
        await Conversation.updateOne({ _id: conversationId, 'members.userId': bob.userId }, { $set: { 'members.$.mutedUntil': new Date(Date.now() - 1) } })
        const tablet = acknowledging(await app.client())
        const view = await login(tablet, { username: 'bob', password: PASSWORD })
        await lookAway(tablet)
        expect(ownEntry(view.conversations[0], bob)).not.toHaveProperty('muted')
        await send(alice.socket, messageTo(conversationId, 'second'))
        expect((await pushes(2))[1].payload.body).toBe('second')
    })

    it('for good replaces a mute for a while, and the other way round', async () => {
        await start()
        const { bob, conversationId } = await talking()
        const stored = async () => ownEntry(await Conversation.findById(conversationId).lean(), bob)

        await mute(bob.socket, conversationId, { forMinutes: 60 })
        expect((await stored()).mutedUntil).toBeInstanceOf(Date)
        await mute(bob.socket, conversationId)
        expect(await stored()).toMatchObject({ muted: true })
        expect((await stored()).mutedUntil).toBeUndefined()
        await mute(bob.socket, conversationId, { forMinutes: 8 * 60 })
        expect((await stored()).mutedUntil).toBeInstanceOf(Date)
        await ask(bob.socket, 'muteConversation', { conversationId, mute: false })
        expect(await stored()).not.toHaveProperty('muted')
        expect(await stored()).not.toHaveProperty('mutedUntil')
    })

    it.each([
        ['no conversation', { mute: true }],
        ['no saying which', { conversationId: 'x' }],
        ['a time that is not a number of minutes', { conversationId: 'x', mute: true, forMinutes: '60' }],
        ['no time at all', { conversationId: 'x', mute: true, forMinutes: 0 }],
        ['longer than a week', { conversationId: 'x', mute: true, forMinutes: 7 * 24 * 60 + 1 }],
        ['a query for a conversation', { conversationId: { $ne: '' }, mute: true }],
    ])('refuses %s', async (_what, payload) => {
        await start()
        const bob = await account('bob')

        expect(await ask(bob.socket, 'muteConversation', payload)).toEqual({ ok: false, message: 'Invalid request' })
    })

    it('is only for one’s own conversations, with one answer for the rest', async () => {
        await start()
        const { alice, bob, conversationId } = await talking()
        const carol = await guest('carol')
        const unknown = { ok: false, message: 'Unknown conversation' }

        expect(await mute(carol.socket, conversationId)).toEqual(unknown)
        expect(await mute(carol.socket, dm(carol, alice))).toEqual(unknown)
        expect(await mute(await app.client(), conversationId)).toEqual({ ok: false, message: 'Not logged in' })
        // (A guest may mute too: it is their conversation as much as anyone's.)
        expect(await mute(alice.socket, conversationId)).toEqual({ ok: true })
        expect(ownEntry(await Conversation.findById(conversationId).lean(), bob)).not.toHaveProperty('muted')
    })
})

describe('saying whether the app is being looked at', () => {
    it('takes yes or no from someone logged in, and tells nobody', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await guest('bob')
        const seen = []
        alice.socket.onAny((event, payload) => seen.push([event, payload]))

        expect(await ask(bob.socket, 'setAttention', { visible: false })).toEqual({ ok: true })
        expect(await ask(bob.socket, 'setAttention', { visible: true })).toEqual({ ok: true })
        await settle()

        expect(seen).toEqual([])
    })

    it('refuses anything else', async () => {
        await start()
        const bob = await guest('bob')

        expect(await ask(bob.socket, 'setAttention', { visible: 'no' })).toEqual({ ok: false, message: 'Invalid request' })
        expect(await ask(bob.socket, 'setAttention', {})).toEqual({ ok: false, message: 'Invalid request' })
        expect(await ask(await app.client(), 'setAttention', { visible: true })).toEqual({ ok: false, message: 'Not logged in' })
    })
})

describe('someone away from a computer whose window is still in front', () => {
    it('is pushed to: an idle device is not being looked at', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await account('bob')
        await subscribe(bob.socket)
        const conversationId = dm(alice, bob)

        // In front, and in use: no push.
        await send(alice.socket, messageTo(conversationId, 'one'))
        await pushes(0)

        expect(await ask(bob.socket, 'setIdle', { idle: true })).toEqual({ ok: true })
        await send(alice.socket, messageTo(conversationId, 'two'))
        expect((await pushes(1))[0].payload.body).toBe('two')

        // Back at it.
        expect(await ask(bob.socket, 'setIdle', { idle: false })).toEqual({ ok: true })
        await send(alice.socket, messageTo(conversationId, 'three'))
        await pushes(1)
    })
})

describe('a page that is behind something when it logs in', () => {
    it('says so as it logs in, and is not taken to be looked at for a moment first', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await account('bob')
        await subscribe(bob.socket)
        // The same device again, on a new connection — its page in a background tab.
        const socket = acknowledging(await app.client())
        expect((await login(socket, { session: bob.session, sessionToken: bob.sessionToken, visible: false })).ok).toBe(true)

        await send(alice.socket, messageTo(dm(alice, bob), 'are you there?'))

        await pushes(1)
    })

    it('is taken to be looked at when it says nothing, or anything else', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await account('bob')
        await subscribe(bob.socket)
        const socket = acknowledging(await app.client())
        expect((await login(socket, { session: bob.session, sessionToken: bob.sessionToken, visible: 'no' })).ok).toBe(true)

        await send(alice.socket, messageTo(dm(alice, bob)))

        await pushes(0)
    })
})

describe('a subscription being stored', () => {
    // Runs `meanwhile` in the middle of `push:subscribe`: after the subscription is stored.
    const whileSubscribing = meanwhile => {
        const deleteMany = PushSubscription.deleteMany.bind(PushSubscription)
        vi.spyOn(PushSubscription, 'deleteMany').mockImplementationOnce(async filter => {
            await meanwhile()
            return deleteMany(filter)
        })
    }

    it('is kept when the connection merely drops meanwhile: the device is still signed in', async () => {
        await start()
        const bob = await account('bob')
        whileSubscribing(async () => {
            bob.socket.disconnect()
            await expect.poll(async () => (await onlineUsers(app)).length).toBe(0)
        })

        bob.socket.emit('push:subscribe', { subscription: browser(1) }, () => {})

        await expect.poll(endpoints).toEqual([browser(1).endpoint])
        await settle()
        expect(await endpoints()).toEqual([browser(1).endpoint])
    })

    it('is not kept when the device is signed out meanwhile', async () => {
        await start()
        const bob = await account('bob')
        whileSubscribing(async () => {
            expect(await ask(bob.socket, 'logout')).toEqual({ ok: true })
        })

        await subscribe(bob.socket)

        await expect.poll(endpoints).toEqual([])
    })
})

describe('a message that is deleted', () => {
    it('before anyone was told of it is not pushed at all', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        // Deleted while the server is still finding out whom to tell.
        const find = PushSubscription.find.bind(PushSubscription)
        vi.spyOn(PushSubscription, 'find').mockImplementationOnce(filter => ({
            lean: async () => {
                await Message.updateMany({}, { $set: { kind: 'deleted' }, $unset: { text: 1 } })
                return find(filter).lean()
            },
        }))

        expect((await send(alice.socket, messageTo(dm(alice, bob), 'taken back at once'))).ok).toBe(true)

        await pushes(0)
    })

    it('is withdrawn only after its own notification has gone: the later of the two is the one that stays', async () => {
        let release
        const held = new Promise(resolve => { release = resolve })
        await start({ pushSender: async (subscription, payload, options) => {
            pushed.push({ endpoint: subscription.endpoint, payload, options })
            if (!payload.withdrawn) await held
            return { ok: true }
        } })
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        const sent = await send(alice.socket, messageTo(dm(alice, bob), 'slow to go'))
        await vi.waitFor(() => expect(pushed).toHaveLength(1))

        expect(await ask(alice.socket, 'deleteMessage', { id: sent.id })).toEqual({ ok: true })
        await settle()
        expect(pushed).toHaveLength(1)
        release()

        expect((await pushes(2)).map(push => push.payload.body)).toEqual(['slow to go', 'Message deleted'])
    })

    it('has its notification replaced, for whoever was sent one — at the push service too', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        const conversationId = dm(alice, bob)
        const sent = await send(alice.socket, messageTo(conversationId, 'not meant for you'))
        const [first] = await pushes(1)

        expect(await ask(alice.socket, 'deleteMessage', { id: sent.id })).toEqual({ ok: true })

        const [, second] = await pushes(2)
        expect(second.endpoint).toBe(first.endpoint)
        expect(second.payload).toEqual({
            conversationId, messageId: sent.id, title: 'alice', body: 'Message deleted', tag: conversationId, withdrawn: true,
        })
        expect(first.payload.messageId).toBe(sent.id)
        // Filed under the same topic: it replaces one still waiting for a device out of reach.
        expect(second.options.topic).toBe(first.options.topic)
        expect(JSON.stringify(second)).not.toContain('not meant for you')
        // And who was told is not kept with what is left of the message.
        expect((await Message.findById(sent.id).lean()).pushedTo).toBeUndefined()
    })

    it('says who took it back in a group', async () => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob')
        const carol = await guest('carol')
        const created = await ask(alice.socket, 'createGroup', { name: 'Rome', userIds: [bob.userId, carol.userId] })
        const sent = await send(alice.socket, messageTo(created.conversationId, 'oops'))
        await pushes(1)

        await ask(alice.socket, 'deleteMessage', { id: sent.id })

        expect((await pushes(2))[1].payload).toMatchObject({ title: 'Rome', body: 'alice: Message deleted', withdrawn: true })
    })

    it('sends nothing to someone who was sent no notification of it', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await account('bob')
        await subscribe(bob.socket)
        // (Bob is looking: the message arrives on his screen, and is not pushed.)
        const sent = await send(alice.socket, messageTo(dm(alice, bob), 'seen at once'))
        await settle()
        await lookAway(bob.socket)

        expect(await ask(alice.socket, 'deleteMessage', { id: sent.id })).toEqual({ ok: true })
        await settle()

        expect(pushed).toEqual([])
    })

    it('sends nothing when a later message has taken its notification’s place already', async () => {
        await start()
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        const conversationId = dm(alice, bob)
        const first = await send(alice.socket, messageTo(conversationId, 'one'))
        await pushes(1)
        await send(alice.socket, messageTo(conversationId, 'two'))
        await pushes(2)

        expect(await ask(alice.socket, 'deleteMessage', { id: first.id })).toEqual({ ok: true })
        await settle()

        expect(pushed.map(push => push.payload.body)).toEqual(['one', 'two'])
    })

    it('is deleted whatever becomes of the push', async () => {
        await start({ pushSender: async (_subscription, payload) => {
            if (payload.withdrawn) throw new Error('no push service')
            return { ok: true }
        } })
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const alice = await guest('alice')
        const bob = await subscriber('bob')
        const sent = await send(alice.socket, messageTo(dm(alice, bob), 'x'))
        await vi.waitFor(async () => expect((await Message.findById(sent.id).lean()).pushedTo).toEqual([bob.userId]))

        expect(await ask(alice.socket, 'deleteMessage', { id: sent.id })).toEqual({ ok: true })
        await settle()
    })
})

describe('several tabs of one browser', () => {
    it('can all say the same subscription at the same moment', async () => {
        await start()
        const bob = await account('bob')
        const tabs = [bob.socket]
        for (let index = 0; index < 4; index += 1) {
            const socket = acknowledging(await app.client())
            expect((await login(socket, { session: bob.session })).ok).toBe(true)
            tabs.push(socket)
        }

        const answers = await Promise.all(tabs.map(socket => subscribe(socket)))

        expect(answers).toEqual(tabs.map(() => ({ ok: true })))
        expect(await endpoints()).toEqual([browser(1).endpoint])
    })
})

describe('the sender', () => {
    it('never throws: what cannot be sent is an answer like any other', async () => {
        const { createPushSender } = await import('../src/push.js')
        const { generateVAPIDKeys } = await import('web-push')
        const send = createPushSender({ ...generateVAPIDKeys(), subject: 'https://chat.example' })

        // (Keys no browser made: refused before anything is sent anywhere.)
        expect(await send(browser(1), { title: 'x' }, { ttlSeconds: 60 })).toEqual({ ok: false, status: null, gone: false })
    })
})

describe('whether a call is announced by a push', () => {
    const member = { userId: 'bob', username: 'bob' }
    const base = { member, authorId: 'alice', kind: 'ringing', status: 'online', looking: false, subscriptions: 1, now: 1000 }

    it('is yes for someone who has asked for notifications and is not looking', () => {
        expect(wantsPush(base)).toBe(true)
        expect(wantsPush({ ...base, status: 'invisible' })).toBe(true)
        // (What they asked to hear of in a group has nothing to do with a call.)
        expect(wantsPush({ ...base, member: { ...member, notify: 'mentions' } })).toBe(true)
    })

    it.each([
        ['someone with no browser subscribed', { subscriptions: 0 }],
        ['someone looking at the app', { looking: true }],
        ['someone who asked not to be disturbed', { status: 'dnd' }],
        ['someone who has muted the caller', { member: { ...member, muted: true } }],
        ['someone whose identity is gone', { member: { ...member, gone: true } }],
    ])('is no for %s', (_what, change) => {
        expect(wantsPush({ ...base, ...change })).toBe(false)
    })

    it('says who is calling, with what, and what became of it — under a tag of its own', () => {
        const call = { callId: 'c1', conversationId: 'dm:a::b', from: { userId: 'a', username: 'alice' }, media: 'video' }
        expect(callNotificationOf(call, 'incoming')).toEqual({
            conversationId: 'dm:a::b', messageId: null, title: 'alice', body: 'Incoming video call', tag: 'call:dm:a::b', call: 'incoming', callId: 'c1',
        })
        expect(callNotificationOf({ ...call, media: 'audio' }, 'incoming').body).toBe('Incoming call')
        expect(callNotificationOf(call, 'missed')).toMatchObject({ body: 'Missed video call', tag: 'call:dm:a::b', call: 'missed' })
        expect(callNotificationOf({ ...call, media: 'audio' }, 'missed').body).toBe('Missed call')
        expect(callNotificationOf(call, 'over')).toMatchObject({ tag: 'call:dm:a::b', call: 'over' })
    })
})

describe('a call to someone whose app is not in front of them', () => {
    const invite = (socket, to, media = 'audio') => ask(socket, 'call:invite', { to: to.userId, media })
    const callLines = async count => {
        await vi.waitFor(async () => expect(await Message.countDocuments({ kind: 'call' })).toBe(count))
        return Message.find({ kind: 'call' }).sort({ timestamp: 1 }).lean()
    }
    const RINGS_BRIEFLY = { callRingTimeoutMs: 100, callPushRingTimeoutMs: 300 }
    const UNAVAILABLE = { ok: false, message: 'They cannot be reached right now', reason: 'unavailable' }

    it('rings them through a notification when they are not connected, and they find it ringing when they open the app', async () => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob')
        bob.socket.close()
        await vi.waitFor(async () => expect((await onlineUsers(app)).map(user => user.username)).toEqual(['alice']))

        const invited = await invite(alice.socket, bob, 'video')

        expect(invited).toMatchObject({ ok: true, callId: expect.any(String), secret: expect.any(String) })
        const [push] = await pushes(1)
        expect(push.endpoint).toBe(browser(1).endpoint)
        expect(push.payload).toEqual({
            conversationId: dm(alice, bob), messageId: null, title: 'alice', body: 'Incoming video call', tag: `call:${dm(alice, bob)}`, call: 'incoming', callId: invited.callId,
        })
        // Wanted now or not at all: it is not kept for longer than the call rings.
        expect(push.options).toMatchObject({ urgency: 'high', ttlSeconds: 45 })
        expect(JSON.stringify(push)).not.toContain(invited.secret)

        // They tap it: the app opens, signs in, and is ringing.
        const phone = acknowledging(await app.client())
        const ringing = nextEvent(phone, 'call:incoming')
        await login(phone, { session: bob.session })
        expect(await ringing).toMatchObject({ callId: invited.callId, from: { username: 'alice' }, media: 'video' })
        const accepted = nextEvent(alice.socket, 'call:accepted')
        expect(await ask(phone, 'call:accept', { callId: invited.callId })).toMatchObject({ ok: true })
        await accepted

        await ask(alice.socket, 'call:end', { callId: invited.callId })
        await callLines(1)
    })

    it('says “Missed call” in the notification’s place when nobody comes, and in the conversation', async () => {
        await start(RINGS_BRIEFLY)
        const alice = await account('alice')
        const bob = await subscriber('bob')
        bob.socket.close()
        await settle()
        const ended = nextEvent(alice.socket, 'call:ended')

        await invite(alice.socket, bob)

        expect((await ended).reason).toBe('missed')
        const [incoming, missed] = await pushes(2)
        expect(missed.payload).toMatchObject({ title: 'alice', body: 'Missed call', call: 'missed', tag: incoming.payload.tag })
        expect(missed.options.topic).toBe(incoming.options.topic)
        // (As pressing as the ringing: a sleeping phone is not left saying a call rings.)
        expect(missed.options.urgency).toBe('high')
        // (It is still worth knowing tomorrow.)
        expect(missed.options.ttlSeconds).toBeGreaterThan(incoming.options.ttlSeconds)
        expect((await callLines(1))[0].data.outcome).toBe('missed')
    })

    it('says the same when the caller gives up', async () => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob')
        bob.socket.close()
        await settle()
        const invited = await invite(alice.socket, bob)
        await pushes(1)

        await ask(alice.socket, 'call:cancel', { callId: invited.callId })

        expect((await pushes(2))[1].payload).toMatchObject({ body: 'Missed call', call: 'missed' })
        await callLines(1)
    })

    it.each([
        ['who has asked for notifications', true],
        ['who has not', false],
    ])('gives a caller the same of someone invisible as of someone not connected (%s)', async (_what, subscribed) => {
        await start(RINGS_BRIEFLY)
        const alice = await account('alice')
        const heard = ['call:ended', 'call:accepted', 'call:peer'].map(event => record(alice.socket, event))
        // What alice is given of a call to each: the answer, and everything after it.
        const whatACallerSees = async person => {
            for (const events of heard) events.length = 0
            const answer = await invite(alice.socket, person)
            await settle(500)
            const told = heard.flat().map(event => ({ ...event, callId: 'a call' }))
            return JSON.stringify({ answer: { ...answer, callId: answer.callId && 'a call', secret: answer.secret && 'a secret' }, told })
        }
        const person = async name => {
            const someone = await account(name)
            if (subscribed) await subscribe(someone.socket, browser(name.length))
            await lookAway(someone.socket)
            return someone
        }
        const away = await person('bob')
        away.socket.close()
        const invisible = await person('carol')
        await ask(invisible.socket, 'setStatus', { status: 'invisible' })
        const ringing = record(invisible.socket, 'call:incoming')
        await settle()

        const ofSomeoneAway = await whatACallerSees(away)
        const ofSomeoneInvisible = await whatACallerSees(invisible)

        expect(ofSomeoneInvisible).toBe(ofSomeoneAway)
        expect(ofSomeoneAway).toContain(subscribed ? '"reason":"missed"' : '"reason":"unavailable"')
        // Someone invisible who can be rung is rung on the devices they have open, too.
        expect(ringing).toHaveLength(subscribed ? 1 : 0)
        expect(pushed.filter(push => push.payload.call === 'incoming')).toHaveLength(subscribed ? 2 : 0)
        await callLines(2)
    })

    it('finds someone invisible who is in a call as unreachable as ever', async () => {
        await start()
        const alice = await account('alice')
        const carol = await account('carol')
        const bob = await subscriber('bob')
        await ask(bob.socket, 'setStatus', { status: 'invisible' })
        const first = await invite(alice.socket, bob)

        expect(await invite(carol.socket, bob)).toEqual(UNAVAILABLE)

        await ask(alice.socket, 'call:cancel', { callId: first.callId })
        await callLines(2)
    })

    it('notifies someone whose app is open but behind something, as well as ringing there — and only rings where it is in front', async () => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob')
        const ringing = record(bob.socket, 'call:incoming')

        const hidden = await invite(alice.socket, bob)
        expect((await pushes(1))[0].payload.call).toBe('incoming')
        expect(ringing).toHaveLength(1)
        await ask(bob.socket, 'call:decline', { callId: hidden.callId })
        await callLines(1)

        await ask(bob.socket, 'setAttention', { visible: true })
        const inFront = await invite(alice.socket, bob)
        await settle()
        expect(ringing).toHaveLength(2)
        expect(pushed.filter(push => push.payload.call === 'incoming')).toHaveLength(1)
        await ask(bob.socket, 'call:decline', { callId: inFront.callId })
        await callLines(2)
    })

    it('sends no notification to someone who asked not to be disturbed: the caller is told so, or — of someone not connected — only that nobody came', async () => {
        await start(RINGS_BRIEFLY)
        const alice = await account('alice')
        const bob = await subscriber('bob')
        await ask(bob.socket, 'setStatus', { status: 'dnd' })

        expect(await invite(alice.socket, bob)).toMatchObject({ ok: false, reason: 'dnd' })
        bob.socket.close()
        await settle()
        // (What they chose before they left is not shown to anyone, and is not told so either.)
        const ended = nextEvent(alice.socket, 'call:ended')
        expect(await invite(alice.socket, bob)).toMatchObject({ ok: true })
        // And if they come back while it "rings", it does not ring them: they asked.
        const phone = acknowledging(await app.client())
        const rung = record(phone, 'call:incoming')
        await login(phone, { session: bob.session })
        expect((await ended).reason).toBe('missed')
        expect(rung).toEqual([])

        await settle()
        expect(pushed).toHaveLength(0)
        await callLines(2)
    })

    it('does not tell a caller that someone who is not there has muted them: it rings, and they are sent nothing', async () => {
        await start(RINGS_BRIEFLY)
        const alice = await account('alice')
        const bob = await subscriber('bob')
        await send(alice.socket, messageTo(dm(alice, bob), 'hello'))
        await pushes(1)
        await ask(bob.socket, 'muteConversation', { conversationId: dm(alice, bob), mute: true })
        bob.socket.close()
        await settle()
        const ended = nextEvent(alice.socket, 'call:ended')

        expect(await invite(alice.socket, bob)).toMatchObject({ ok: true })

        expect((await ended).reason).toBe('missed')
        await settle()
        expect(pushed).toHaveLength(1)
        await callLines(1)
    })

    it('asks a push service that did not take “Missed call” once more: nothing else takes the ringing one down', async () => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob')
        bob.socket.close()
        await settle()
        const invited = await invite(alice.socket, bob)
        await pushes(1)
        answers = [{ ok: false, status: 503 }]

        await ask(alice.socket, 'call:cancel', { callId: invited.callId })

        const [, first, second] = await pushes(3)
        expect(first.payload).toMatchObject({ call: 'missed', callId: invited.callId })
        expect(second.payload).toEqual(first.payload)
        await callLines(1)
    })

    it('still says “Missed call” on a browser that was signed out while the call rang', async () => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob')
        bob.socket.close()
        await settle()
        const invited = await invite(alice.socket, bob)
        await pushes(1)
        await PushSubscription.deleteMany({ userId: bob.userId })

        await ask(alice.socket, 'call:cancel', { callId: invited.callId })

        const [, missed] = await pushes(2)
        expect(missed.endpoint).toBe(browser(1).endpoint)
        expect(missed.payload).toMatchObject({ call: 'missed', callId: invited.callId })
        await callLines(1)
    })

    it('does not let one caller ring someone who is not there over and over, nor leave them a line each time', async () => {
        await start({ callRetryMs: 400 })
        const alice = await account('alice')
        const carol = await account('carol')
        const bob = await subscriber('bob')
        bob.socket.close()
        await settle()
        // Given up and made again (with picture, say): that much, at once.
        for (const media of ['audio', 'video']) {
            const made = await invite(alice.socket, bob, media)
            expect(made).toMatchObject({ ok: true })
            await ask(alice.socket, 'call:cancel', { callId: made.callId })
        }
        await pushes(4)

        // A third time: not yet — and they are free for someone else to call.
        expect(await invite(alice.socket, bob)).toEqual(UNAVAILABLE)
        expect(await invite(alice.socket, bob)).toEqual(UNAVAILABLE)
        const fromCarol = await invite(carol.socket, bob)
        expect(fromCarol).toMatchObject({ ok: true })
        await ask(carol.socket, 'call:cancel', { callId: fromCarol.callId })
        await pushes(6)
        await callLines(3)

        // After a while, they can be tried again.
        await settle(450)
        const later = await invite(alice.socket, bob)
        expect(later).toMatchObject({ ok: true })
        await ask(alice.socket, 'call:cancel', { callId: later.callId })
        await callLines(4)
        await pushes(8)
    })

    it('leaves someone who cannot be reached two lines at most for a caller who keeps trying', async () => {
        await start()
        const alice = await account('alice')
        const bob = await guest('bob')
        bob.socket.close()
        await settle()

        for (let press = 0; press < 4; press++) expect(await invite(alice.socket, bob)).toEqual(UNAVAILABLE)

        await settle()
        expect(await callLines(2)).toHaveLength(2)
    })

    it('says nothing afterwards to a browser that has become someone else’s while the call rang', async () => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob')
        const carol = await account('carol')
        bob.socket.close()
        await settle()
        const invited = await invite(alice.socket, bob)
        await pushes(1)
        await subscribe(carol.socket, browser(1))

        await ask(alice.socket, 'call:cancel', { callId: invited.callId })

        await callLines(1)
        await settle()
        expect(pushed).toHaveLength(1)
    })

    it.each([
        ['answered', 'call:accept'],
        ['declined', 'call:decline'],
    ])('takes the notification away on their other devices once it is %s on one', async (_what, event) => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob', 1)
        const phone = await device(bob)
        await subscribe(phone, browser(2))
        await lookAway(phone)
        const invited = await invite(alice.socket, bob)
        await pushes(2)

        expect(await ask(phone, event, { callId: invited.callId })).toMatchObject({ ok: true })

        const [incoming, , over] = await pushes(3)
        // (Not on the device that did it: its page takes its own away.)
        expect(over.endpoint).toBe(browser(1).endpoint)
        expect(over.payload).toMatchObject({ call: 'over', body: 'Call ended', tag: `call:${dm(alice, bob)}` })
        // (And it waits for a device that is out of reach for longer than the ringing did.)
        expect(over.options.ttlSeconds).toBeGreaterThan(incoming.options.ttlSeconds)
        if (event === 'call:accept') await ask(alice.socket, 'call:end', { callId: invited.callId })
        await callLines(1)
        await settle()
        expect(pushed).toHaveLength(3)
    })

    it('rings someone who is shown as here no longer for having notifications on: that would tell a caller of a mute', async () => {
        await start({ callRingTimeoutMs: 100, callPushRingTimeoutMs: 60_000 })
        const alice = await account('alice')
        const bob = await subscriber('bob')
        await lookAway(bob.socket)
        const ended = nextEvent(alice.socket, 'call:ended')

        await invite(alice.socket, bob)

        // (Notified as well as rung, and still missed after the ordinary time.)
        expect((await ended).reason).toBe('missed')
        expect((await pushes(2)).map(push => push.payload.call)).toEqual(['incoming', 'missed'])
        await callLines(1)
    })

    it('does not leave a notification ringing when the server stops', async () => {
        await start()
        const alice = await account('alice')
        const bob = await subscriber('bob')
        bob.socket.close()
        await settle()
        await invite(alice.socket, bob)
        await pushes(1)
        const sent = pushed

        // (Only the server: what `stop` clears away afterwards is still needed for this.)
        await new Promise(resolve => app.io.close(resolve))

        await vi.waitFor(() => expect(sent).toHaveLength(2))
        expect(sent[1].payload).toMatchObject({ body: 'Missed call', call: 'missed' })
    })

    it('leaves a guest, who has no notifications, as unreachable as before', async () => {
        await start()
        const alice = await account('alice')
        const bob = await guest('bob')
        bob.socket.close()
        await settle()

        expect(await invite(alice.socket, bob)).toEqual(UNAVAILABLE)
        await callLines(1)
    })
})

describe('what names someone', () => {
    it.each([
        ['@bob are you there?'], ['are you there @bob'], ['(@BOB)'], ['hey @bob, look'], ['@alice @bob'], ['line\n@bob'],
    ])('does: %s', text => {
        expect(mentions(text, 'bob')).toBe(true)
    })

    it.each([
        ['bob are you there?'], ['@bobby'], ['@bob-2'], ['mail@bob'], ['@@bob'], ['@ bob'], [''], [undefined],
    ])('does not: %s', text => {
        expect(mentions(text, 'bob')).toBe(false)
    })
})

describe('being told only of what names you, in a group', () => {
    const about = (socket, conversationId, what) => ask(socket, 'notifyAbout', { conversationId, about: what })
    const ownEntry = (conversation, person) => conversation.members.find(member => member.userId === person.userId)

    const group = async () => {
        const alice = await account('alice')
        const bob = await subscriber('bob', 1)
        const carol = await subscriber('carol', 2)
        const { conversationId } = await ask(alice.socket, 'createGroup', { name: 'Rome', userIds: [bob.userId, carol.userId] })
        return { alice, bob, carol, conversationId }
    }

    it('pushes them only the messages that name them, and everyone else everything', async () => {
        await start()
        const { alice, bob, carol, conversationId } = await group()
        const told = nextEvent(bob.socket, 'conversationUpdated')
        const toldToCarol = record(carol.socket, 'conversationUpdated')

        expect(await about(bob.socket, conversationId, 'mentions')).toEqual({ ok: true })

        const { conversation } = await told
        expect(ownEntry(conversation, bob).notify).toBe('mentions')
        await send(alice.socket, messageTo(conversationId, 'anyone for lunch?'))
        expect((await pushes(1)).map(push => push.endpoint)).toEqual([browser(2).endpoint])
        await send(alice.socket, messageTo(conversationId, 'and you, @Bob?'))
        expect((await pushes(3)).slice(1).map(push => push.endpoint).sort()).toEqual([browser(1).endpoint, browser(2).endpoint])
        // Their own business: nobody else is told.
        expect(JSON.stringify(toldToCarol)).not.toContain('notify')
        const tablet = acknowledging(await app.client())
        const again = await login(tablet, { username: 'carol', password: PASSWORD })
        await lookAway(tablet)
        expect(JSON.stringify(again.conversations)).not.toContain('notify')

        expect(await about(bob.socket, conversationId, 'all')).toEqual({ ok: true })
        expect((await Conversation.findById(conversationId).lean()).members.find(member => member.userId === bob.userId)).not.toHaveProperty('notify')
        await send(alice.socket, messageTo(conversationId, 'pizza then'))
        await pushes(5)
    })

    it.each([
        ['a conversation between two people', async ({ alice, bob }) => {
            await send(alice.socket, messageTo(dm(alice, bob), 'hello'))
            return { conversationId: dm(alice, bob), about: 'mentions' }
        }],
        ['a group they are not in', async ({ alice, carol }) => {
            const { conversationId } = await ask(alice.socket, 'createGroup', { name: 'Two', userIds: [carol.userId] })
            return { conversationId, about: 'mentions' }
        }],
        ['something else to be told of', async ({ conversationId }) => ({ conversationId, about: 'nothing' })],
        ['no conversation', async () => ({ about: 'mentions' })],
    ])('is refused for %s', async (_what, payloadOf) => {
        await start()
        const people = await group()

        const answer = await ask(people.bob.socket, 'notifyAbout', await payloadOf(people))

        expect(answer.ok).toBe(false)
        expect(JSON.stringify(await Conversation.find({}).lean())).not.toContain('"notify"')
    })
})
