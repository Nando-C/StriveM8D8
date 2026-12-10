import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Message } from '../src/models/message.js'
import { REACTIONS } from '../src/sockets/messages.js'
import {
    acknowledging, ask, connectTestDatabase, disconnectTestDatabase, dm, getHistory, join, messageTo, nextEvent, record, send,
    settle, startApp,
} from './helpers.js'

let app

beforeAll(connectTestDatabase)
afterAll(disconnectTestDatabase)
beforeEach(async () => {
    app = await startApp()
})
afterEach(async () => {
    vi.restoreAllMocks()
    await app.stop()
})

const UNKNOWN_MESSAGE = { ok: false, message: 'Unknown message' }

// Guests whose clients acknowledge what they are sent, as the real client does.
const people = async (...names) => {
    const joined = []
    for (const name of names) {
        const person = await join(app, name)
        acknowledging(person.socket)
        joined.push(person)
    }
    return joined
}

/** Sends and resolves with the acknowledgement, once `to` has the message. */
const say = async (from, to, conversationId, text, extra = {}) => {
    const arrived = to.map(person => nextEvent(person.socket, 'message'))
    const ack = await send(from.socket, { ...messageTo(conversationId, text), ...extra })
    if (ack.ok) await Promise.all(arrived)
    else arrived.forEach(promise => promise.catch(() => {}))
    return ack
}

const group = async (creator, others) => {
    const told = [creator, ...others].map(member => nextEvent(member.socket, 'message'))
    const ack = await ask(creator.socket, 'createGroup', { name: 'Trip', userIds: others.map(other => other.userId) })
    await Promise.all(told)
    return ack.conversationId
}

const historyOf = async (person, conversationId) => (await getHistory(person.socket, { conversationId })).messages

describe('replying to a message', () => {
    it('carries what it answers, live and in history, to both people', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'shall we   meet\nat eight?')

        const arrives = nextEvent(alice.socket, 'message')
        const answer = await send(bob.socket, { ...messageTo(id, 'yes'), replyTo: first.id })
        expect(answer.ok).toBe(true)

        const quote = { id: first.id, from: alice.userId, fromName: 'alice', text: 'shall we meet at eight?' }
        expect(await arrives).toMatchObject({ id: answer.id, text: 'yes', replyTo: quote })
        for (const person of [alice, bob]) {
            const messages = await historyOf(person, id)
            expect(messages.at(-1).replyTo).toEqual(quote)
            expect(messages[0]).not.toHaveProperty('replyTo')
        }
    })

    it('is refused for anything that is not a message said in that conversation, and nothing is saved', async () => {
        const [alice, bob, carol] = await people('alice', 'bob', 'carol')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'hello')
        const elsewhere = await say(alice, [carol], dm(alice, carol), 'psst')
        const groupId = await group(alice, [bob])
        const line = await Message.findOne({ conversationKey: groupId, kind: 'system' }).lean()

        // Somebody else's conversation, a made-up id, a line about a group, no id at all.
        expect(await send(bob.socket, { ...messageTo(id), replyTo: elsewhere.id })).toEqual(UNKNOWN_MESSAGE)
        expect(await send(bob.socket, { ...messageTo(id), replyTo: 'f'.repeat(24) })).toEqual(UNKNOWN_MESSAGE)
        expect(await send(bob.socket, { ...messageTo(groupId), replyTo: line._id.toString() })).toEqual(UNKNOWN_MESSAGE)
        expect(await send(bob.socket, { ...messageTo(id), replyTo: { $ne: null } })).toEqual({ ok: false, message: 'Invalid message' })
        expect(await send(bob.socket, { ...messageTo(id), replyTo: null })).toEqual({ ok: false, message: 'Invalid message' })
        // A conversation nobody has written in has nothing to answer — and is not begun by trying.
        expect(await send(bob.socket, { ...messageTo(dm(bob, carol)), replyTo: first.id })).toEqual(UNKNOWN_MESSAGE)
        expect(await historyOf(carol, dm(bob, carol))).toEqual([])

        await ask(alice.socket, 'deleteMessage', { id: first.id })
        expect(await send(bob.socket, { ...messageTo(id), replyTo: first.id })).toEqual(UNKNOWN_MESSAGE)
        expect(await Message.countDocuments({ replyTo: { $exists: true } })).toBe(0)
    })

    it('keeps none of the words of a message that is then deleted', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'a secret')
        const answer = await say(bob, [alice], id, 'noted', { replyTo: first.id })

        expect(await ask(alice.socket, 'deleteMessage', { id: first.id })).toEqual({ ok: true })

        const kept = (await historyOf(bob, id)).find(message => message.id === answer.id)
        expect(kept.replyTo).toEqual({ id: first.id, from: alice.userId, fromName: 'alice', text: null, missing: 'deleted' })
        expect(JSON.stringify(await Message.find({}).lean())).not.toContain('a secret')
    })

    it('a failure while deleting leaves the message there to delete again, and no words behind once it is', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'a secret')
        await say(bob, [alice], id, 'noted', { replyTo: first.id })

        vi.spyOn(Message, 'updateMany').mockRejectedValueOnce(new Error('down'))
        expect(await ask(alice.socket, 'deleteMessage', { id: first.id })).toEqual({ ok: false, message: 'Could not be saved' })
        expect((await Message.findById(first.id).lean()).kind).toBe('text')

        const told = nextEvent(bob.socket, 'messageDeleted')
        expect(await ask(alice.socket, 'deleteMessage', { id: first.id })).toEqual({ ok: true })
        await told
        expect(JSON.stringify(await Message.find({}).lean())).not.toContain('a secret')
    })

    it('an answer to a message deleted while it was being sent is delivered without its words', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'a secret')
        // The message goes between the answer's being let through and its being saved.
        const create = Message.create.bind(Message)
        vi.spyOn(Message, 'create').mockImplementationOnce(async document => {
            await Message.updateOne({ _id: first.id }, { $set: { kind: 'deleted' }, $unset: { text: 1 } })
            return create(document)
        })
        const arrives = nextEvent(alice.socket, 'message')
        const answer = await send(bob.socket, { ...messageTo(id, 'noted'), replyTo: first.id })
        expect(answer.ok).toBe(true)
        expect((await arrives).replyTo).toEqual({ id: first.id, from: alice.userId, fromName: 'alice', text: null, missing: 'deleted' })
        expect(JSON.stringify(await Message.find({}).lean())).not.toContain('a secret')
    })

    it('shows nothing of the message answered to someone who joined the group after it', async () => {
        const [alice, bob, carol] = await people('alice', 'bob', 'carol')
        const groupId = await group(alice, [bob])
        const early = await say(alice, [bob], groupId, 'before carol')

        // (Carol joins with the line that says so: it is not sent to her.)
        const added = [alice, bob].map(member => nextEvent(member.socket, 'message'))
        expect(await ask(alice.socket, 'addMembers', { conversationId: groupId, userIds: [carol.userId] })).toEqual({ ok: true })
        await Promise.all(added)

        const toCarol = nextEvent(carol.socket, 'message')
        const toAlice = nextEvent(alice.socket, 'message')
        const answer = await send(bob.socket, { ...messageTo(groupId, 'about that'), replyTo: early.id })
        const hidden = { id: early.id, from: null, fromName: null, text: null, missing: 'unavailable' }
        expect((await toCarol).replyTo).toEqual(hidden)
        expect((await toAlice).replyTo).toMatchObject({ text: 'before carol' })
        expect((await historyOf(carol, groupId)).find(message => message.id === answer.id).replyTo).toEqual(hidden)

        // Nor can she answer it, or react to it, herself.
        expect(await send(carol.socket, { ...messageTo(groupId), replyTo: early.id })).toEqual(UNKNOWN_MESSAGE)
        expect(await ask(carol.socket, 'react', { id: early.id, emoji: '👍' })).toEqual(UNKNOWN_MESSAGE)
    })

    it('keeps none of the words of a message older than messages are kept', async () => {
        await app.stop()
        app = await startApp({ messageTtlHours: 1 })
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'short-lived')
        const answer = await say(bob, [alice], id, 'noted', { replyTo: first.id })
        const quoteAsSent = async () => (await historyOf(alice, id)).find(message => message.id === answer.id).replyTo
        expect(await quoteAsSent()).toMatchObject({ text: 'short-lived' })

        // The first message is gone by now; its answer has most of an hour left.
        await Message.deleteOne({ _id: first.id })
        await Message.updateOne({ _id: answer.id }, { $set: { 'replyTo.ts': Date.now() - 61 * 60_000 } })
        expect(await quoteAsSent()).toEqual({ id: first.id, from: alice.userId, fromName: 'alice', text: null, missing: 'expired' })
    })

    it('says how many files the answered message had', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'look')
        await Message.updateOne({ _id: first.id }, { $set: { attachments: [{ id: 'a', name: 'a.png' }, { id: 'b', name: 'b.png' }] } })
        const answer = await say(bob, [alice], id, 'nice', { replyTo: first.id })
        expect((await historyOf(alice, id)).find(message => message.id === answer.id).replyTo).toMatchObject({ text: 'look', attachments: 2 })
    })
})

describe('reacting to a message', () => {
    it('tells everyone in the conversation, the one who reacted too, and is there in history', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'hello')
        const told = [alice, bob].map(person => nextEvent(person.socket, 'reaction'))
        expect(await ask(bob.socket, 'react', { id: first.id, emoji: '👍' })).toEqual({ ok: true })
        const reaction = { conversationId: id, id: first.id, userId: bob.userId, username: 'bob', emoji: '👍' }
        expect(await Promise.all(told)).toEqual([reaction, reaction])

        expect((await historyOf(alice, id))[0].reactions).toEqual([{ userId: bob.userId, username: 'bob', emoji: '👍' }])
    })

    it('is one each: another choice replaces the first, and null takes it back', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'hello')
        const reactions = async () => (await historyOf(alice, id))[0].reactions

        await ask(bob.socket, 'react', { id: first.id, emoji: '👍' })
        await ask(alice.socket, 'react', { id: first.id, emoji: '😂' })
        await ask(bob.socket, 'react', { id: first.id, emoji: '❤️' })
        expect(await reactions()).toEqual([
            { userId: alice.userId, username: 'alice', emoji: '😂' },
            { userId: bob.userId, username: 'bob', emoji: '❤️' },
        ])

        const told = nextEvent(alice.socket, 'reaction')
        expect(await ask(bob.socket, 'react', { id: first.id, emoji: null })).toEqual({ ok: true })
        expect(await told).toMatchObject({ userId: bob.userId, emoji: null })
        await ask(alice.socket, 'react', { id: first.id })
        expect(await reactions()).toBeUndefined()
    })

    it('keeps everyone’s when several people react at the same moment', async () => {
        const [alice, bob, carol, dave] = await people('alice', 'bob', 'carol', 'dave')
        const groupId = await group(alice, [bob, carol, dave])
        const first = await say(alice, [bob, carol, dave], groupId, 'who is in?')

        const answers = await Promise.all([alice, bob, carol, dave].flatMap((person, index) => [
            ask(person.socket, 'react', { id: first.id, emoji: REACTIONS[index] }),
            ask(person.socket, 'react', { id: first.id, emoji: REACTIONS[index + 1] }),
        ]))
        expect(answers.every(answer => answer.ok)).toBe(true)
        const stored = (await Message.findById(first.id).lean()).reactions
        expect(stored.map(reaction => reaction.userId).sort()).toEqual([alice, bob, carol, dave].map(person => person.userId).sort())
    })

    it('is refused for an emoji that is not offered, a message that cannot be read, and anything not said', async () => {
        const [alice, bob, carol] = await people('alice', 'bob', 'carol')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'hello')
        const heard = [record(alice.socket, 'reaction'), record(carol.socket, 'reaction')]
        const invalid = { ok: false, message: 'Invalid reaction' }

        for (const emoji of ['x', '$from', '👍👍', 7, {}, ['👍'], '']) {
            expect(await ask(bob.socket, 'react', { id: first.id, emoji })).toEqual(invalid)
        }
        expect(await ask(bob.socket, 'react', { id: { $ne: null }, emoji: '👍' })).toEqual(invalid)
        expect(await ask(bob.socket, 'react', {})).toEqual(invalid)
        // Not carol's conversation; no such message; a line about a group; a deleted message.
        expect(await ask(carol.socket, 'react', { id: first.id, emoji: '👍' })).toEqual(UNKNOWN_MESSAGE)
        expect(await ask(bob.socket, 'react', { id: 'f'.repeat(24), emoji: '👍' })).toEqual(UNKNOWN_MESSAGE)
        const groupId = await group(alice, [bob])
        const line = await Message.findOne({ conversationKey: groupId, kind: 'system' }).lean()
        expect(await ask(bob.socket, 'react', { id: line._id.toString(), emoji: '👍' })).toEqual(UNKNOWN_MESSAGE)
        await ask(alice.socket, 'deleteMessage', { id: first.id })
        expect(await ask(bob.socket, 'react', { id: first.id, emoji: '👍' })).toEqual(UNKNOWN_MESSAGE)

        await settle()
        expect(heard).toEqual([[], []])
        expect(await Message.countDocuments({ 'reactions.0': { $exists: true } })).toBe(0)
    })

    it('goes with the message when it is deleted', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const id = dm(alice, bob)
        const first = await say(alice, [bob], id, 'hello')
        await ask(bob.socket, 'react', { id: first.id, emoji: '👍' })
        await ask(alice.socket, 'deleteMessage', { id: first.id })
        const left = (await historyOf(bob, id))[0]
        expect(left).toMatchObject({ kind: 'deleted', text: null })
        expect(left).not.toHaveProperty('reactions')
    })

    it('offers exactly the emoji the client shows (the same table as in the client’s test)', () => {
        expect(REACTIONS).toEqual(['👍', '❤️', '😂', '😮', '😢', '🙏'])
    })

    it('is limited per connection', async () => {
        const [alice, bob] = await people('alice', 'bob')
        const first = await say(alice, [bob], dm(alice, bob), 'hello')
        const answers = []
        for (let index = 0; index < 21; index++) answers.push(await ask(bob.socket, 'react', { id: first.id, emoji: REACTIONS[index % 2] }))
        expect(answers.slice(0, 20).every(answer => answer.ok)).toBe(true)
        expect(answers[20]).toEqual({ ok: false, message: 'Too many requests, slow down' })
    })
})
