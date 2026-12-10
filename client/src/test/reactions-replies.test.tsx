import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import {
  disconnect, dm, fakeSocket, idOf, loginAs, message, messageBox, messageRow, messages, personButton, renderApp, serverSays, user,
} from '@/test/harness'
import { mergeConfirmed, fromServer } from '@/lib/messages'
import { mediaQueries } from '@/test/setup'
import { REACTIONS, countReactions, withReaction } from '@/lib/reactions'
import type { Message, Quote, SendMessagePayload } from '@/types/protocol'

const mid = (n: number) => n.toString(16).padStart(24, '0')
const BOB = dm('alice', 'bob')

/** A message in the chat between alice (the user) and bob, written by `from`. */
const said = (n: number, from: 'alice' | 'bob', text: string, more: Partial<Message> = {}): Message =>
  message(from, from === 'alice' ? 'bob' : 'alice', text, { id: mid(n), timestamp: n * 1000, ...more })

const open = async (history: Message[]) => {
  renderApp()
  const events = await loginAs('alice', [user('bob')])
  await events.click(personButton('bob'))
  serverSays('history', { conversationId: BOB, messages: history, hasMore: false })
  return events
}

const answer = (event: string, response: unknown) => act(() => fakeSocket.last(event).ack?.(response))
const replyBar = () => screen.getByRole('group', { name: 'Reply' })
const inRow = (text: string) => within(messageRow(text))
const chips = (text: string) =>
  [...messageRow(text).querySelectorAll('[data-reaction]')].map(chip => chip.textContent)
const bobs = (emoji: string) => ({ userId: idOf('bob'), username: 'bob', emoji })
const alices = (emoji: string) => ({ userId: idOf('alice'), username: 'alice', emoji })

describe('reacting to a message', () => {
  it('asks the server, and shows the reaction when the server says so', async () => {
    const events = await open([said(1, 'bob', 'shall we?')])
    await events.click(inRow('shall we?').getByRole('button', { name: 'React to this message' }))
    await events.click(await screen.findByRole('button', { name: 'Thumbs up' }))

    expect(fakeSocket.last('react').payload).toEqual({ id: mid(1), emoji: '👍' })
    // Nothing is changed in advance.
    expect(chips('shall we?')).toEqual([])

    serverSays('reaction', { conversationId: BOB, id: mid(1), ...alices('👍') })
    answer('react', { ok: true })
    expect(chips('shall we?')).toEqual(['👍'])
    const chip = inRow('shall we?').getByRole('button', { name: 'Thumbs up, 1: You' })
    expect(chip).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Heart' })).not.toBeInTheDocument())
  })

  it('counts one emoji once, says who gave it, and replaces a person’s earlier one', async () => {
    await open([said(1, 'alice', 'done', { reactions: [bobs('👍'), alices('👍')] })])
    expect(chips('done')).toEqual(['👍2'])
    expect(inRow('done').getByRole('button', { name: 'Thumbs up, 2: You, bob' })).toBeInTheDocument()

    serverSays('reaction', { conversationId: BOB, id: mid(1), ...bobs('❤️') })
    expect(chips('done')).toEqual(['👍', '❤️'])
    expect(inRow('done').getByRole('button', { name: 'Heart, 1: bob' })).toHaveAttribute('aria-pressed', 'false')

    serverSays('reaction', { conversationId: BOB, id: mid(1), userId: idOf('bob'), username: 'bob', emoji: null })
    expect(chips('done')).toEqual(['👍'])
  })

  it('pressing a reaction gives the same one, and pressing one’s own takes it back', async () => {
    const events = await open([said(1, 'bob', 'news', { reactions: [bobs('😂')] })])
    await events.click(inRow('news').getByRole('button', { name: 'Laughing, 1: bob' }))
    expect(fakeSocket.last('react').payload).toEqual({ id: mid(1), emoji: '😂' })

    serverSays('reaction', { conversationId: BOB, id: mid(1), ...alices('😂') })
    answer('react', { ok: true })
    await events.click(inRow('news').getByRole('button', { name: 'Laughing, 2: You, bob' }))
    expect(fakeSocket.last('react').payload).toEqual({ id: mid(1), emoji: null })
  })

  it('says why if the server refuses, and cannot be asked while disconnected', async () => {
    const events = await open([said(1, 'bob', 'hm', { reactions: [bobs('👍')] })])
    await events.click(inRow('hm').getByRole('button', { name: 'React to this message' }))
    await events.click(await screen.findByRole('button', { name: 'Sad' }))
    answer('react', { ok: false, message: 'Unknown message' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Unknown message')
    await events.keyboard('{Escape}')

    disconnect()
    expect(inRow('hm').getByRole('button', { name: 'React to this message' })).toBeDisabled()
    expect(inRow('hm').getByRole('button', { name: 'Thumbs up, 1: bob' })).toBeDisabled()
  })

  it('is offered for what was said only, and goes with a message that is deleted', async () => {
    await open([said(1, 'bob', 'gone soon', { reactions: [alices('👍')] }), said(2, 'bob', '', { kind: 'deleted', text: null })])
    expect(screen.getAllByRole('button', { name: 'React to this message' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Reply to this message' })).toHaveLength(1)

    serverSays('messageDeleted', { conversationId: BOB, id: mid(1) })
    await waitFor(() => expect(messages()).toEqual(['bob deleted a message', 'bob deleted a message']))
    expect(document.querySelector('[data-reaction]')).toBeNull()
    // (One that arrives late for it changes nothing.)
    serverSays('reaction', { conversationId: BOB, id: mid(1), ...bobs('👍') })
    expect(document.querySelector('[data-reaction]')).toBeNull()
  })
})

describe('replying to a message', () => {
  it('shows what is being answered above the box, sends its id, and shows it in the bubble', async () => {
    const events = await open([said(1, 'bob', 'shall we meet at eight?')])
    await events.click(inRow('shall we meet at eight?').getByRole('button', { name: 'Reply to this message' }))

    const bar = replyBar()
    expect(bar).toHaveTextContent('Replying to bob')
    expect(bar).toHaveTextContent('shall we meet at eight?')
    expect(messageBox('bob')).toHaveFocus()

    await events.type(messageBox('bob'), 'yes{Enter}')
    const sent = fakeSocket.last('sendmessage').payload as SendMessagePayload
    expect(sent).toMatchObject({ conversationId: BOB, text: 'yes', replyTo: mid(1) })
    expect(screen.queryByRole('group', { name: 'Reply' })).not.toBeInTheDocument()

    // At once, while it is still being sent.
    const row = [...screen.getByRole('log').querySelectorAll('li')].at(-1)!
    expect(row).toHaveTextContent('In reply to bob')
    expect(row.querySelector('[data-quote]')).toHaveTextContent('shall we meet at eight?')
    expect(row.querySelector('[data-words]')).toHaveTextContent('yes')

    // The next message answers nothing.
    await events.type(messageBox('bob'), 'see you{Enter}')
    expect(fakeSocket.last('sendmessage').payload).not.toHaveProperty('replyTo')
  })

  it('is given up with the button or Escape', async () => {
    const events = await open([said(1, 'alice', 'my own')])
    const reply = () => events.click(inRow('my own').getByRole('button', { name: 'Reply to this message' }))

    await reply()
    expect(replyBar()).toHaveTextContent('Replying to yourself')
    await events.click(screen.getByRole('button', { name: 'Cancel reply' }))
    expect(screen.queryByRole('group', { name: 'Reply' })).not.toBeInTheDocument()

    await reply()
    await events.type(messageBox('bob'), '{Escape}')
    expect(screen.queryByRole('group', { name: 'Reply' })).not.toBeInTheDocument()
    await events.type(messageBox('bob'), 'plain{Enter}')
    expect(fakeSocket.last('sendmessage').payload).not.toHaveProperty('replyTo')
  })

  it('is given up when the message being answered is deleted meanwhile', async () => {
    const events = await open([said(1, 'bob', 'never mind')])
    await events.click(inRow('never mind').getByRole('button', { name: 'Reply to this message' }))
    serverSays('messageDeleted', { conversationId: BOB, id: mid(1) })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Reply' })).not.toBeInTheDocument())
  })

  it('shows a received answer with what it answers, and none of the words of one deleted since', async () => {
    const quote: Quote = { id: mid(1), from: idOf('alice'), fromName: 'alice', text: 'are you there?' }
    await open([said(1, 'alice', 'are you there?'), said(2, 'bob', 'here', { replyTo: quote })])

    const row = screen.getByRole('log').querySelector(`[data-message-id="${mid(2)}"]`)!
    expect(row).toHaveTextContent('In reply to You')
    expect(row.querySelector('[data-quote]')).toHaveTextContent('are you there?')
    expect(within(row as HTMLElement).getByRole('button', { name: /In reply to You/ })).toBeInTheDocument()

    serverSays('messageDeleted', { conversationId: BOB, id: mid(1) })
    await waitFor(() => expect(row.querySelector('[data-quote]')).toHaveTextContent('Deleted message'))
    expect(row).not.toHaveTextContent('are you there?')
    expect(within(row as HTMLElement).queryByRole('button', { name: /In reply to/ })).not.toBeInTheDocument()
  })

  it('a quote of a message further back than those loaded is shown, but leads nowhere', async () => {
    await open([said(5, 'bob', 'about earlier', { replyTo: { id: mid(1), from: idOf('alice'), fromName: 'alice', text: 'long ago' } })])
    expect(document.querySelector('[data-quote]')).toHaveTextContent('long ago')
    expect(screen.queryByRole('button', { name: /In reply to/ })).not.toBeInTheDocument()
    // Once it is loaded, the quote leads to it.
    serverSays('history', { conversationId: BOB, messages: [said(1, 'alice', 'long ago')], hasMore: false })
    expect(await screen.findByRole('button', { name: /In reply to You/ })).toBeInTheDocument()
  })

  it('words a quote of files, and one from before the reader joined', async () => {
    await open([
      said(1, 'bob', 'first', { replyTo: { id: mid(90), from: idOf('bob'), fromName: 'bob', text: '', attachments: 2 } }),
      said(2, 'bob', 'second', { replyTo: { id: mid(91), from: null, fromName: null, text: null, missing: 'unavailable' } }),
    ])
    const quotes = [...document.querySelectorAll('[data-quote]')].map(quote => quote.textContent)
    expect(quotes).toEqual(['2 files', 'A message from before you joined'])
  })
})

describe('on a phone', () => {
  const hold = async (text: string) => {
    const bubble = messageRow(text).querySelector('[data-bubble]')!
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 50, clientY: 50 })
    const menu = await screen.findByRole('group', { name: 'React with' }, { timeout: 2000 })
    fireEvent.pointerUp(bubble, { pointerType: 'touch' })
    return menu
  }

  it('a message held down opens its menu: reactions, reply, and deleting one’s own after being asked', async () => {
    mediaQueries.handheld = true
    const events = await open([said(1, 'bob', 'from bob'), said(2, 'alice', 'my own')])

    await events.click(within(await hold('from bob')).getByRole('button', { name: 'Heart' }))
    expect(fakeSocket.last('react').payload).toEqual({ id: mid(1), emoji: '❤️' })
    // Somebody else's message cannot be deleted.
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    answer('react', { ok: true })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'React with' })).not.toBeInTheDocument())

    await hold('from bob')
    await events.click(screen.getByRole('button', { name: 'Reply' }))
    expect(replyBar()).toHaveTextContent('Replying to bob')

    await hold('my own')
    await events.click(screen.getByRole('button', { name: 'Delete' }))
    expect(fakeSocket.sent('deleteMessage')).toEqual([])
    expect(screen.getByText(/Delete this message for everyone\?/)).toBeInTheDocument()
    await events.click(screen.getByRole('button', { name: 'Delete' }))
    expect(fakeSocket.last('deleteMessage').payload).toEqual({ id: mid(2) })
  })

  it('a pen held down, or a mouse’s menu button, opens the same menu', async () => {
    mediaQueries.handheld = true
    await open([said(1, 'bob', 'from bob')])
    const bubble = messageRow('from bob').querySelector('[data-bubble]')!

    fireEvent.pointerDown(bubble, { pointerType: 'pen', clientX: 50, clientY: 50 })
    await screen.findByRole('group', { name: 'React with' }, { timeout: 2000 })
    fireEvent.pointerUp(bubble, { pointerType: 'pen' })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('group', { name: 'React with' })).not.toBeInTheDocument())

    fireEvent.contextMenu(bubble)
    expect(await screen.findByRole('group', { name: 'React with' })).toBeInTheDocument()
  })

  it('holding another message while a menu is open closes that menu, and opens no second one', async () => {
    mediaQueries.handheld = true
    await open([said(1, 'bob', 'from bob'), said(2, 'bob', 'and another')])
    const first = messageRow('from bob').querySelector('[data-bubble]')!
    const second = messageRow('and another').querySelector('[data-bubble]')!

    fireEvent.pointerDown(first, { pointerType: 'touch', clientX: 50, clientY: 50 })
    await screen.findByRole('group', { name: 'React with' }, { timeout: 2000 })
    fireEvent.pointerUp(first, { pointerType: 'touch' })

    fireEvent.pointerDown(second, { pointerType: 'touch', clientX: 50, clientY: 90 })
    await waitFor(() => expect(screen.queryByRole('group', { name: 'React with' })).not.toBeInTheDocument())
    await new Promise(resolve => setTimeout(resolve, 600))
    fireEvent.pointerUp(second, { pointerType: 'touch' })
    expect(screen.queryByRole('group', { name: 'React with' })).not.toBeInTheDocument()

    // The next hold opens its menu as usual.
    fireEvent.pointerDown(second, { pointerType: 'touch', clientX: 50, clientY: 90 })
    expect(await screen.findByRole('group', { name: 'React with' }, { timeout: 2000 })).toBeInTheDocument()
  })

  it('a tap, or a finger that moves on, opens nothing', async () => {
    mediaQueries.handheld = true
    await open([said(1, 'bob', 'from bob')])
    const bubble = messageRow('from bob').querySelector('[data-bubble]')!
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 50, clientY: 50 })
    fireEvent.pointerUp(bubble, { pointerType: 'touch' })
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 50, clientY: 50 })
    fireEvent.pointerMove(bubble, { pointerType: 'touch', clientX: 50, clientY: 90 })
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(screen.queryByRole('group', { name: 'React with' })).not.toBeInTheDocument()
  })
})

describe('what history says, against what was heard live', () => {
  it('a page read before a reaction, arriving after it, does not take the reaction away', async () => {
    await open([said(1, 'bob', 'hello')])
    serverSays('reaction', { conversationId: BOB, id: mid(1), ...bobs('👍') })
    expect(chips('hello')).toEqual(['👍'])
    // The page the server read a moment earlier.
    serverSays('history', { conversationId: BOB, messages: [said(1, 'bob', 'hello')], hasMore: false })
    expect(chips('hello')).toEqual(['👍'])
    // Nor does it bring back one that was taken back.
    serverSays('reaction', { conversationId: BOB, id: mid(1), userId: idOf('bob'), username: 'bob', emoji: null })
    serverSays('history', { conversationId: BOB, messages: [said(1, 'bob', 'hello', { reactions: [bobs('👍')] })], hasMore: false })
    expect(chips('hello')).toEqual([])
  })

  it('a reaction heard before its message was loaded is there when the message is', async () => {
    renderApp()
    const events = await loginAs('alice', [user('bob')])
    await events.click(personButton('bob'))
    serverSays('reaction', { conversationId: BOB, id: mid(1), ...bobs('😂') })
    serverSays('history', { conversationId: BOB, messages: [said(1, 'alice', 'a joke')], hasMore: false })
    expect(chips('a joke')).toEqual(['😂'])
  })

  it('a message deleted while this page was away is shown deleted once history says so', async () => {
    await open([])
    serverSays('message', said(1, 'bob', 'live words'))
    expect(messages()).toEqual(['live words'])
    serverSays('history', { conversationId: BOB, messages: [said(1, 'bob', '', { kind: 'deleted', text: null })], hasMore: false })
    await waitFor(() => expect(messages()).toEqual(['bob deleted a message']))
  })

  it('a refused press on a reaction says why', async () => {
    const events = await open([said(1, 'bob', 'hm', { reactions: [bobs('👍')] })])
    await events.click(inRow('hm').getByRole('button', { name: 'Thumbs up, 1: bob' }))
    answer('react', { ok: false, message: 'Too many requests, slow down' })
    expect(await inRow('hm').findByRole('alert')).toHaveTextContent('Too many requests, slow down')
  })
})

describe('the pieces', () => {
  it('the emoji offered are exactly those the server takes (the same table as in the server’s test)', () => {
    expect(REACTIONS.map(reaction => reaction.emoji)).toEqual(['👍', '❤️', '😂', '😮', '😢', '🙏'])
  })

  it('a reaction is one per person', () => {
    const one = withReaction(undefined, bobs('👍'))
    expect(withReaction(one, bobs('❤️'))).toEqual([bobs('❤️')])
    expect(withReaction(one, { ...bobs('👍'), emoji: null })).toBeUndefined()
    expect(countReactions([bobs('👍'), alices('😂'), { userId: 'c', username: 'carol', emoji: '👍' }], idOf('alice'))).toEqual([
      { emoji: '👍', count: 2, own: false, names: 'bob, carol' },
      { emoji: '😂', count: 1, own: true, names: 'You' },
    ])
  })

  it('history brings a message that arrived live up to date without replacing it', () => {
    const live = fromServer(said(1, 'bob', 'hi'), idOf('alice'), 5000)
    const same = mergeConfirmed([live], [fromServer(said(1, 'bob', 'hi'), idOf('alice'), null)])
    expect(same[0]).toBe(live)

    const [merged] = mergeConfirmed([live], [fromServer(said(1, 'bob', 'hi', { reactions: [alices('👍')] }), idOf('alice'), null)])
    expect(merged).toMatchObject({ arrivedAt: 5000, reactions: [alices('👍')] })
    const [cleared] = mergeConfirmed([merged], [fromServer(said(1, 'bob', 'hi'), idOf('alice'), null)])
    expect(cleared).not.toHaveProperty('reactions')
    expect(cleared.arrivedAt).toBe(5000)
  })
})
