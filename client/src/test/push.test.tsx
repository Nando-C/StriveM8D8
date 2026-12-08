import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ATTENTION_RETRY_MS } from '@/lib/attention'
import { CONVERSATION_PARAM, CALL_OVER, IN_USE, OPEN_CONVERSATION, answerWhetherCallIsOver, callDealtWith, forgetConversationFromAddress } from '@/lib/push'
import {
  chatButton, connectAs, conversation, disconnect, dm, fakeSocket, idOf, listedChats, loggedInPayload, loginAs, message,
  messageBox, messages, personButton, renderApp, sendButton, serverSays, user,
} from '@/test/harness'
import { serverConfig } from '@/test/setup'
// The worker's own source, as text: it is a plain script, not a module of the app.
import workerSource from '../../public/sw.js?raw'
import type { ConversationSummary, LoggedInPayload } from '@/types/protocol'

// Notifications: what the client does about them, with the browser's side played by
// fakes (jsdom has no service worker, no push manager and no Notification) and the
// server's, as everywhere, by the test. Real delivery cannot be tested here.

const ACCOUNT_KEY = 'strive-chat.account'
const REMEMBERED_KEY = 'strive-chat.push'
/** A public key as the server gives it: 65 bytes, URL-safe base64. */
const KEY_BYTES = Uint8Array.from({ length: 65 }, (_, index) => (index * 7 + 4) % 256)
const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const KEY = toBase64Url(KEY_BYTES)

const answer = (event: string, response: object) => act(() => fakeSocket.last(event).ack?.(response))

// ---------- the browser, faked

interface FakeSubscription {
  endpoint: string
  options: { applicationServerKey: ArrayBuffer | null }
  toJSON: () => object
  unsubscribe: ReturnType<typeof vi.fn>
}

const subscriptionAt = (endpoint: string, key: Uint8Array = KEY_BYTES): FakeSubscription => ({
  endpoint,
  options: { applicationServerKey: key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) as ArrayBuffer },
  toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: 'the-p256dh-key', auth: 'the-auth-key' } }),
  unsubscribe: vi.fn(async () => true),
})

const installed: Array<() => void> = []
const define = (target: object, name: string, value: unknown) => {
  Object.defineProperty(target, name, { value, configurable: true, writable: true })
  installed.push(() => {
    delete (target as Record<string, unknown>)[name]
  })
}

afterEach(() => {
  // (The app goes first: it is still using the browser that is about to be taken away.)
  cleanup()
  while (installed.length > 0) installed.pop()!()
  // (What a test made the browser say of itself — its name, whether it has focus.)
  vi.restoreAllMocks()
  forgetConversationFromAddress()
})

/**
 * A browser that can do push. `permission` is what the user has told it so far; `asked`
 * is what they answer when asked; `held` is the subscription it already has, if any.
 */
const browserWithPush = ({ permission = 'default', asked = 'granted', held = null }: {
  permission?: NotificationPermission
  asked?: NotificationPermission
  held?: FakeSubscription | null
} = {}) => {
  const browser = {
    permission,
    held,
    shown: [] as { close: ReturnType<typeof vi.fn> }[],
    requestPermission: vi.fn(async () => {
      browser.permission = asked
      return asked
    }),
    register: vi.fn(async () => registration),
    subscribe: vi.fn(async (options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => {
      browser.held = subscriptionAt('https://fcm.googleapis.com/fcm/send/new', options.applicationServerKey)
      return browser.held
    }),
    workerListeners: new Set<(event: MessageEvent) => void>(),
    /** As the service worker does when a notification is tapped. */
    workerSays(data: unknown, ports: { postMessage: (answer: unknown) => void }[] = []) {
      act(() => {
        for (const listener of browser.workerListeners) listener({ data, ports } as unknown as MessageEvent)
      })
    },
  }
  const registration = {
    pushManager: { getSubscription: async () => browser.held, subscribe: browser.subscribe },
    getNotifications: async () => browser.shown,
  }
  define(window, 'Notification', {
    get permission() {
      return browser.permission
    },
    requestPermission: browser.requestPermission,
  })
  define(window, 'PushManager', class {})
  define(navigator, 'serviceWorker', {
    register: browser.register,
    ready: Promise.resolve(registration),
    getRegistration: async () => registration,
    addEventListener: (_type: string, listener: (event: MessageEvent) => void) => browser.workerListeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MessageEvent) => void) => browser.workerListeners.delete(listener),
  })
  return browser
}

// ---------- the app, signed in

const withPushOnServer = () => {
  serverConfig.current = { signup: 'open', guests: true, protocol: 2, push: true, vapidPublicKey: KEY }
}

const asAccount = (username: string, conversations: ConversationSummary[] = []): LoggedInPayload => ({
  ...loggedInPayload(username, [user('bob')], 'token-1', undefined, conversations),
  kind: 'account',
})

/** A tab signed in to an account, chat on screen. */
const signedIn = async (conversations: ConversationSummary[] = []) => {
  window.localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ username: 'alice', session: 'device-session' }))
  renderApp()
  serverSays('loggedin', asAccount('alice', conversations))
  await screen.findByRole('navigation', { name: 'People online' })
  return userEvent.setup()
}

const openMenu = async (events: ReturnType<typeof userEvent.setup>) => {
  await events.click(screen.getByRole('button', { name: 'Account menu for alice' }))
  return screen.findByRole('menu')
}
const notificationsEntry = (menu: HTMLElement) => within(menu).queryByRole('menuitem', { name: /^Notifications/ })
/** Opens the account menu's Notifications dialog. */
const openNotifications = async (events: ReturnType<typeof userEvent.setup>) => {
  const menu = await openMenu(events)
  await waitFor(() => expect(notificationsEntry(menu)).toBeInTheDocument())
  await events.click(notificationsEntry(menu)!)
  return screen.findByRole('dialog', { name: 'Notifications' })
}

/** The address of the subscription a browser already holds, in these tests. */
const HELD = 'https://fcm.googleapis.com/fcm/send/held'
const rememberedForAlice = () => window.localStorage.setItem(REMEMBERED_KEY, 'alice')

/** Alice signed in on a device that has notifications on, the server told of its subscription again. */
const signedInWithPushOn = async () => {
  withPushOnServer()
  rememberedForAlice()
  const held = subscriptionAt(HELD)
  const browser = browserWithPush({ permission: 'granted', held })
  const events = await signedIn()
  await waitFor(() => expect(subscriptionsSent()).toHaveLength(1))
  await answer('push:subscribe', { ok: true })
  return { events, held, browser }
}

const withBob = () => conversation('alice', 'bob', { last: message('bob', 'alice', 'hello') })
const subscriptionsSent = () => fakeSocket.sent<{ subscription: { endpoint: string } }>('push:subscribe')

describe('the Notifications entry of the account menu', () => {
  it('is not there where the server sends no notifications', async () => {
    browserWithPush()
    const events = await signedIn()

    expect(notificationsEntry(await openMenu(events))).not.toBeInTheDocument()
  })

  it('is not there for a guest: a subscription belongs to an account’s device', async () => {
    withPushOnServer()
    browserWithPush()
    renderApp()
    const events = await loginAs('alice', [user('bob')])
    await events.click(screen.getByRole('button', { name: 'Account menu for alice' }))
    const menu = await screen.findByRole('menu')
    // (Long enough for the server's configuration to have arrived.)
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(notificationsEntry(menu)).not.toBeInTheDocument()
  })

  it.each([
    ['Off', { permission: 'default' as const }],
    ['Blocked', { permission: 'denied' as const }],
  ])('says %s beside it', async (word, browser) => {
    withPushOnServer()
    browserWithPush(browser)
    const events = await signedIn()
    const menu = await openMenu(events)

    await waitFor(() => expect(notificationsEntry(menu)).toHaveTextContent(`Notifications${word}`))
  })
})

describe('turning notifications on', () => {
  it('asks the browser, subscribes it to the server’s key, and tells the server', async () => {
    withPushOnServer()
    const browser = browserWithPush()
    const events = await signedIn()
    const dialog = await openNotifications(events)

    await events.click(within(dialog).getByRole('button', { name: 'Turn on notifications' }))
    await waitFor(() => expect(subscriptionsSent()).toHaveLength(1))

    expect(browser.requestPermission).toHaveBeenCalledTimes(1)
    expect(browser.register).toHaveBeenCalledWith('/sw.js')
    const [options] = browser.subscribe.mock.calls[0]
    expect(options.userVisibleOnly).toBe(true)
    expect([...options.applicationServerKey]).toEqual([...KEY_BYTES])
    // Exactly the address and the two keys: nothing else the browser says of it.
    expect(subscriptionsSent()[0]).toEqual({
      subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/new', keys: { p256dh: 'the-p256dh-key', auth: 'the-auth-key' } },
    })

    await answer('push:subscribe', { ok: true })
    expect(await within(dialog).findByText('Notifications are on for this device.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Send a test notification' })).toBeEnabled()
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBe('alice')
  })

  it('shows what to do when the browser refuses for good', async () => {
    withPushOnServer()
    const browser = browserWithPush({ asked: 'denied' })
    const events = await signedIn()
    const dialog = await openNotifications(events)

    await events.click(within(dialog).getByRole('button', { name: 'Turn on notifications' }))

    expect(await within(dialog).findByText('Notifications are blocked for this site in the browser’s settings.')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Turn on notifications' })).not.toBeInTheDocument()
    expect(browser.subscribe).not.toHaveBeenCalled()
    expect(subscriptionsSent()).toEqual([])
  })

  it('stays off, without complaint, when the browser’s question is closed unanswered', async () => {
    withPushOnServer()
    browserWithPush({ asked: 'default' })
    const events = await signedIn()
    const dialog = await openNotifications(events)

    await events.click(within(dialog).getByRole('button', { name: 'Turn on notifications' }))

    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Turn on notifications' })).toBeEnabled())
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(subscriptionsSent()).toEqual([])
  })

  it('says why when the server will not have the subscription, and is not on', async () => {
    withPushOnServer()
    browserWithPush()
    const events = await signedIn()
    const dialog = await openNotifications(events)
    await events.click(within(dialog).getByRole('button', { name: 'Turn on notifications' }))
    await waitFor(() => expect(subscriptionsSent()).toHaveLength(1))

    await answer('push:subscribe', { ok: false, message: 'Invalid subscription' })

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Invalid subscription')
    expect(within(dialog).getByRole('button', { name: 'Turn on notifications' })).toBeInTheDocument()
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull()
  })

  it('says so when the browser cannot subscribe after all', async () => {
    withPushOnServer()
    const browser = browserWithPush()
    browser.subscribe.mockRejectedValue(new Error('push service not available'))
    const events = await signedIn()
    const dialog = await openNotifications(events)

    await events.click(within(dialog).getByRole('button', { name: 'Turn on notifications' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Notifications could not be turned on')
  })

  it('on an iPhone in a browser tab explains the Home Screen step instead of offering a button that cannot work', async () => {
    withPushOnServer()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) Safari/604.1')
    const events = await signedIn()
    const menu = await openMenu(events)
    await waitFor(() => expect(notificationsEntry(menu)).toHaveTextContent('Not set up'))
    await events.click(notificationsEntry(menu)!)
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' })

    expect(within(dialog).getByText('Add Strive Chat to your Home Screen first.')).toBeInTheDocument()
    expect(within(dialog).getAllByRole('listitem').map(step => step.textContent)).toEqual([
      'Tap the Share button in the browser’s toolbar.', 'Choose “Add to Home Screen”.',
    ])
    expect(within(dialog).queryByRole('button', { name: /Turn on/ })).not.toBeInTheDocument()
  })

  it('says so in a browser that cannot show notifications at all', async () => {
    withPushOnServer()
    const events = await signedIn()
    const dialog = await openNotifications(events)

    expect(within(dialog).getByText('This browser cannot show notifications.')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /Turn on/ })).not.toBeInTheDocument()
  })
})

describe('a device that has notifications on', () => {

  it('tells the server of its subscription again at every login, without asking anyone anything', async () => {
    withPushOnServer()
    rememberedForAlice()
    const browser = browserWithPush({ permission: 'granted', held: subscriptionAt(HELD) })
    const events = await signedIn()

    await waitFor(() => expect(subscriptionsSent().map(sent => sent.subscription.endpoint)).toEqual([HELD]))
    await answer('push:subscribe', { ok: true })
    expect(browser.requestPermission).not.toHaveBeenCalled()
    expect(browser.subscribe).not.toHaveBeenCalled()
    const menu = await openMenu(events)
    await waitFor(() => expect(notificationsEntry(menu)).toHaveTextContent('NotificationsOn'))

    disconnect()
    connectAs('socket-2')
    serverSays('loggedin', asAccount('alice'))
    await waitFor(() => expect(subscriptionsSent()).toHaveLength(2))
  })

  it('subscribes afresh when the browser dropped its subscription, or the server’s key is another', async () => {
    withPushOnServer()
    rememberedForAlice()
    const old = subscriptionAt('https://fcm.googleapis.com/fcm/send/old', Uint8Array.from({ length: 65 }, () => 9))
    const browser = browserWithPush({ permission: 'granted', held: old })
    await signedIn()

    await waitFor(() => expect(subscriptionsSent().map(sent => sent.subscription.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/new']))
    expect(old.unsubscribe).toHaveBeenCalledTimes(1)
    expect(browser.subscribe).toHaveBeenCalledTimes(1)
  })

  it('shows as on while the server has not answered, and after an answer that never came', async () => {
    withPushOnServer()
    rememberedForAlice()
    browserWithPush({ permission: 'granted', held: subscriptionAt(HELD) })
    const events = await signedIn()
    await waitFor(() => expect(subscriptionsSent()).toHaveLength(1))
    const menu = await openMenu(events)
    expect(notificationsEntry(menu)).toHaveTextContent('NotificationsOn')

    await answer('push:subscribe', { ok: false, message: 'No answer from the server.', retryable: true })

    await new Promise(resolve => setTimeout(resolve, 30))
    expect(notificationsEntry(menu)).toHaveTextContent('NotificationsOn')
  })

  it('shows as off once the server has refused the subscription', async () => {
    withPushOnServer()
    rememberedForAlice()
    browserWithPush({ permission: 'granted', held: subscriptionAt(HELD) })
    const events = await signedIn()
    await waitFor(() => expect(subscriptionsSent()).toHaveLength(1))
    const menu = await openMenu(events)

    await answer('push:subscribe', { ok: false, message: 'Invalid subscription' })

    await waitFor(() => expect(notificationsEntry(menu)).toHaveTextContent('NotificationsOff'))
  })

  it('is offered from the first moment of a visit: what the server said last time is remembered, key and all', async () => {
    // (The server is slow to wake: nothing is heard from it during this test.)
    serverConfig.current = null
    window.localStorage.setItem('strive-chat.config', JSON.stringify({ signup: 'open', guests: true, push: KEY }))
    rememberedForAlice()
    const browser = browserWithPush({ permission: 'granted', held: subscriptionAt(HELD) })
    const events = await signedIn()

    await waitFor(() => expect(subscriptionsSent().map(sent => sent.subscription.endpoint)).toEqual([HELD]))
    expect(notificationsEntry(await openMenu(events))).toHaveTextContent('NotificationsOn')
    expect(browser.subscribe).not.toHaveBeenCalled()
  })

  it('is left alone if they were turned on here for someone else, or the browser no longer allows them', async () => {
    withPushOnServer()
    window.localStorage.setItem(REMEMBERED_KEY, 'zoe')
    browserWithPush({ permission: 'granted', held: subscriptionAt(HELD) })
    const events = await signedIn()
    const menu = await openMenu(events)

    await waitFor(() => expect(notificationsEntry(menu)).toHaveTextContent('NotificationsOff'))
    expect(subscriptionsSent()).toEqual([])
  })

  // Signed in, notifications on, their dialog open.
  const on = async () => {
    const { events, held } = await signedInWithPushOn()
    const dialog = await openNotifications(events)
    await within(dialog).findByText('Notifications are on for this device.')
    return { events, dialog, held }
  }

  it('can ask for a test notification', async () => {
    const { events, dialog } = await on()

    await events.click(within(dialog).getByRole('button', { name: 'Send a test notification' }))
    await answer('push:test', { ok: true })

    expect(await within(dialog).findByText('Sent — it should arrive in a moment.')).toBeInTheDocument()
  })

  it('learns from a test that the server no longer has it, and shows as off', async () => {
    const { events, dialog } = await on()

    await events.click(within(dialog).getByRole('button', { name: 'Send a test notification' }))
    await answer('push:test', { ok: false, message: 'Notifications are not on for this device', expired: true })

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Notifications are not on for this device')
    expect(within(dialog).getByRole('button', { name: 'Turn on notifications' })).toBeInTheDocument()
  })

  it('can turn them off: on the server, and in the browser', async () => {
    const { events, dialog, held } = await on()

    await events.click(within(dialog).getByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(fakeSocket.sent('push:unsubscribe')).toEqual([{ endpoint: HELD }]))
    await answer('push:unsubscribe', { ok: true })

    expect(await within(dialog).findByRole('button', { name: 'Turn on notifications' })).toBeInTheDocument()
    expect(held.unsubscribe).toHaveBeenCalledTimes(1)
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull()
  })
})

describe('signing out of a device that has notifications on', () => {
  const signedInWithPush = async () => {
    const { events, held, browser } = await signedInWithPushOn()
    const shown = { close: vi.fn() }
    browser.shown.push(shown)
    return { events, held, shown }
  }
  const signOut = async (events: ReturnType<typeof userEvent.setup>) =>
    events.click(within(await openMenu(events)).getByRole('menuitem', { name: 'Sign out' }))

  it('makes the browser give its subscription up, and takes down what is showing', async () => {
    const { events, held, shown } = await signedInWithPush()

    await signOut(events)

    await waitFor(() => expect(held.unsubscribe).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(shown.close).toHaveBeenCalled())
    // (The server lets go of its side with the device's session.)
    expect(fakeSocket.sent('push:unsubscribe')).toEqual([])
    // Still remembered: signing in again here turns them back on.
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBe('alice')
  })

  it('does so without a connection too — when the server never hears of the sign-out', async () => {
    const { events, held } = await signedInWithPush()
    disconnect()

    await signOut(events)

    await waitFor(() => expect(held.unsubscribe).toHaveBeenCalledTimes(1))
    expect(fakeSocket.sent('logout')).toEqual([])
  })
})

describe('the offer to turn notifications on', () => {
  const offer = () => screen.queryByRole('region', { name: 'Notifications' })
  /** Opens the chat with bob and sends him a message the server takes. */
  const sendOne = async (events: ReturnType<typeof userEvent.setup>) => {
    await events.click(personButton('bob'))
    await events.type(messageBox('bob'), 'hi')
    await events.click(sendButton())
    await answer('sendmessage', { ok: true, id: 'a'.repeat(24), timestamp: Date.now() })
  }

  it('is made after the first message that was sent — not before — and turns them on from there', async () => {
    withPushOnServer()
    const browser = browserWithPush()
    const events = await signedIn()
    await events.click(personButton('bob'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(offer()).not.toBeInTheDocument()

    await sendOne(events)
    const region = await screen.findByRole('region', { name: 'Notifications' })
    expect(region).toHaveTextContent('Get notified when someone writes to you?')
    expect(browser.requestPermission).not.toHaveBeenCalled()

    await events.click(within(region).getByRole('button', { name: 'Turn on' }))
    await waitFor(() => expect(subscriptionsSent()).toHaveLength(1))
    await answer('push:subscribe', { ok: true })
    await waitFor(() => expect(offer()).not.toBeInTheDocument())
  })

  it('is not made again once waved away', async () => {
    withPushOnServer()
    browserWithPush()
    const events = await signedIn()
    await sendOne(events)
    const region = await screen.findByRole('region', { name: 'Notifications' })

    await events.click(within(region).getByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(offer()).not.toBeInTheDocument())

    await events.type(messageBox('bob'), 'again')
    await events.click(sendButton())
    await answer('sendmessage', { ok: true, id: 'b'.repeat(24), timestamp: Date.now() })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(offer()).not.toBeInTheDocument()
  })

  it.each([
    ['a guest', async () => {
      browserWithPush()
      renderApp()
      return loginAs('alice', [user('bob')])
    }],
    ['someone whose browser blocks notifications', async () => {
      browserWithPush({ permission: 'denied' })
      return signedIn()
    }],
    ['someone whose browser cannot show any', async () => signedIn()],
  ])('is not made to %s', async (_who, start) => {
    withPushOnServer()
    const events = await start()

    await sendOne(events)
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(offer()).not.toBeInTheDocument()
  })

  it('on an iPhone in a browser tab leads to the Home Screen steps', async () => {
    withPushOnServer()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) Safari/604.1')
    const events = await signedIn()
    await sendOne(events)
    const region = await screen.findByRole('region', { name: 'Notifications' })
    expect(region).toHaveTextContent('Add Strive Chat to your Home Screen to get notifications.')

    await events.click(within(region).getByRole('button', { name: 'Show me how' }))

    expect(within(await screen.findByRole('dialog', { name: 'Notifications' })).getByText('Choose “Add to Home Screen”.')).toBeInTheDocument()
    expect(offer()).not.toBeInTheDocument()
  })
})

describe('saying whether the page is in front of someone', () => {
  const told = () => fakeSocket.sent<{ visible: boolean }>('setAttention').map(sent => sent.visible)
  const lookAway = () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    act(() => void window.dispatchEvent(new Event('blur')))
  }
  const lookBack = () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    act(() => void window.dispatchEvent(new Event('focus')))
  }

  it('tells the server when that changes, and only then', async () => {
    renderApp()
    await loginAs('alice', [user('bob')])
    expect(told()).toEqual([])

    lookAway()
    lookAway()
    expect(told()).toEqual([false])
    lookBack()
    expect(told()).toEqual([false, true])
  })

  it('says it again on a new connection, which the server takes to be looked at', async () => {
    renderApp()
    await loginAs('alice', [user('bob')])
    lookAway()
    disconnect()
    lookBack()
    lookAway()
    // (Nothing is said while logged out.)
    expect(told()).toEqual([false])

    connectAs('socket-2')
    serverSays('loggedin', loggedInPayload('alice', [user('bob')]))

    await waitFor(() => expect(told()).toEqual([false, false]))
  })

  it('says so at login when the page was opened behind something', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    renderApp()
    await loginAs('alice', [user('bob')])

    await waitFor(() => expect(told()).toEqual([false]))
  })

  it('says it again if the server did not take it: what the server believes decides who is notified', async () => {
    renderApp()
    await loginAs('alice', [user('bob')])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      lookAway()
      await act(async () => fakeSocket.last('setAttention').ack?.({ ok: false, message: 'Slow down' }))
      expect(told()).toEqual([false])
      await act(async () => void vi.advanceTimersByTime(ATTENTION_RETRY_MS))
      expect(told()).toEqual([false, false])

      // Taken this time: said once more only when it changes.
      await act(async () => fakeSocket.last('setAttention').ack?.({ ok: true }))
      await act(async () => void vi.advanceTimersByTime(ATTENTION_RETRY_MS * 3))
      expect(told()).toEqual([false, false])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not say again what has been overtaken by something newer', async () => {
    renderApp()
    await loginAs('alice', [user('bob')])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      lookAway()
      const first = fakeSocket.last('setAttention')
      lookBack()
      await act(async () => first.ack?.({ ok: false, message: 'Slow down' }))
      await act(async () => fakeSocket.last('setAttention').ack?.({ ok: true }))
      await act(async () => void vi.advanceTimersByTime(ATTENTION_RETRY_MS * 3))

      expect(told()).toEqual([false, true])
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes down the notification of a call dealt with here — that one only — and tells the worker so when asked', async () => {
    const browser = browserWithPush({ permission: 'granted' })
    const ringing = { close: vi.fn(), data: { conversationId: 'dm:a::b', callId: 'c1', ringing: true } }
    const message = { close: vi.fn(), data: { conversationId: 'dm:a::c', messageId: 'm1' } }
    const missed = { close: vi.fn(), data: { conversationId: 'dm:a::b', callId: 'c0', ringing: false } }
    browser.shown.push(ringing, message, missed)
    const stop = answerWhetherCallIsOver()
    const answers: unknown[] = []
    const port = { postMessage: (answer: unknown) => answers.push(answer) }

    browser.workerSays({ type: CALL_OVER, callId: 'c1' }, [port])
    await callDealtWith('c1')
    browser.workerSays({ type: CALL_OVER, callId: 'c1' }, [port])
    browser.workerSays({ type: CALL_OVER, callId: 'c2' }, [port])

    expect(answers).toEqual([false, true, false])
    expect(ringing.close).toHaveBeenCalledTimes(1)
    expect(message.close).not.toHaveBeenCalled()
    expect(missed.close).not.toHaveBeenCalled()
    stop()
  })

  it('tells the service worker, when asked, whether someone is at the page', async () => {
    const browser = browserWithPush({ permission: 'granted' })
    renderApp()
    await loginAs('alice', [user('bob')])
    const answers: unknown[] = []
    const port = { postMessage: (answer: unknown) => answers.push(answer) }

    browser.workerSays({ type: IN_USE }, [port])
    lookAway()
    browser.workerSays({ type: IN_USE }, [port])
    // (Anything else is not the question.)
    browser.workerSays({ type: 'something-else' }, [port])

    expect(answers).toEqual([true, false])
  })

  it('says with the login itself that the page is behind something — and nothing of it otherwise', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    renderApp()
    await loginAs('alice', [user('bob')])
    expect(fakeSocket.sent('login')).toEqual([{ username: 'alice', visible: false }])

    disconnect()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    connectAs('socket-2')

    expect(fakeSocket.sent<object>('login').at(-1)).not.toHaveProperty('visible')
  })

  it('takes down the app’s notifications when it is looked at again', async () => {
    const browser = browserWithPush({ permission: 'granted' })
    const shown = { close: vi.fn() }
    browser.shown.push(shown)
    renderApp()
    await loginAs('alice', [user('bob')])
    await waitFor(() => expect(shown.close).toHaveBeenCalled())
    shown.close.mockClear()

    lookAway()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(shown.close).not.toHaveBeenCalled()
    lookBack()

    await waitFor(() => expect(shown.close).toHaveBeenCalledTimes(1))
  })
})

describe('muting a conversation', () => {
  const muteButton = () => screen.queryByRole('button', { name: /^(Mute notifications|Notifications are muted)$/ })
  const mutedSummary = (until: number | null) => {
    const summary = withBob()
    return { ...summary, members: summary.members.map(member => (member.userId === idOf('alice') ? { ...member, muted: { until } } : member)) }
  }
  const openBob = async (summary = withBob()) => {
    withPushOnServer()
    browserWithPush()
    const events = await signedIn([summary])
    await events.click(chatButton('bob'))
    await waitFor(() => expect(muteButton()).toBeInTheDocument())
    return events
  }

  it('asks the server, and shows it once the server says so', async () => {
    const events = await openBob()
    expect(muteButton()).toHaveAccessibleName('Mute notifications')

    await events.click(muteButton()!)
    await events.click(await screen.findByRole('menuitem', { name: 'For 1 hour' }))
    expect(fakeSocket.sent('muteConversation')).toEqual([{ conversationId: dm('alice', 'bob'), mute: true, forMinutes: 60 }])
    // (Nothing is changed in advance.)
    expect(muteButton()).toHaveAccessibleName('Mute notifications')

    await answer('muteConversation', { ok: true })
    serverSays('conversationUpdated', { conversation: mutedSummary(Date.now() + 3600_000) })

    await waitFor(() => expect(muteButton()).toHaveAccessibleName('Notifications are muted'))
    expect(chatButton('bob')).toHaveTextContent('Muted')
  })

  it.each([
    ['For 8 hours', { mute: true, forMinutes: 480 }],
    ['Until I turn it back on', { mute: true, forMinutes: null }],
  ])('offers “%s”', async (label, payload) => {
    const events = await openBob()

    await events.click(muteButton()!)
    await events.click(await screen.findByRole('menuitem', { name: label }))

    expect(fakeSocket.sent('muteConversation')).toEqual([{ conversationId: dm('alice', 'bob'), ...payload }])
  })

  describe('in a group', () => {
    const rome = (notify?: 'mentions'): ConversationSummary => ({
      ...withBob(),
      id: 'group:rome',
      kind: 'group',
      name: 'Rome',
      admin: idOf('bob'),
      members: ['bob', 'alice'].map(name => ({
        userId: idOf(name), username: name, deliveredUpTo: null, readUpTo: null,
        ...(name === 'alice' && notify !== undefined ? { notify } : {}),
      })),
    })
    const openRome = async (summary: ConversationSummary) => {
      withPushOnServer()
      browserWithPush()
      const events = await signedIn([summary])
      await events.click(chatButton('Rome'))
      await waitFor(() => expect(muteButton()).toBeInTheDocument())
      await events.click(muteButton()!)
      return events
    }
    const choice = (name: string) => screen.findByRole('menuitemradio', { name })

    it('offers to be told only of what names the user: asked of the server, shown once it says so', async () => {
      const events = await openRome(rome())
      expect(await choice('All messages')).toBeChecked()
      expect(await choice('Only @mentions of me')).not.toBeChecked()

      await events.click(await choice('Only @mentions of me'))
      expect(fakeSocket.sent('notifyAbout')).toEqual([{ conversationId: 'group:rome', about: 'mentions' }])

      await answer('notifyAbout', { ok: true })
      serverSays('conversationUpdated', { conversation: rome('mentions') })
      await events.click(muteButton()!)
      expect(await choice('Only @mentions of me')).toBeChecked()
    })

    it('shows the choice made earlier, and can go back to everything', async () => {
      const events = await openRome(rome('mentions'))
      expect(await choice('Only @mentions of me')).toBeChecked()

      await events.click(await choice('All messages'))

      expect(fakeSocket.sent('notifyAbout')).toEqual([{ conversationId: 'group:rome', about: 'all' }])
    })

    it('says so when the server refuses', async () => {
      const events = await openRome(rome())
      await events.click(await choice('Only @mentions of me'))

      await answer('notifyAbout', { ok: false, message: 'Unknown conversation' })

      expect(await screen.findByRole('alert')).toHaveTextContent('Unknown conversation')
    })
  })

  it('offers no such choice between two people', async () => {
    const events = await openBob()

    await events.click(muteButton()!)

    await screen.findByRole('menuitem', { name: 'For 1 hour' })
    expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument()
  })

  it('says until when, and can be undone', async () => {
    const until = new Date()
    until.setHours(23, 58, 0, 0)
    const events = await openBob(mutedSummary(until.getTime()))
    expect(muteButton()).toHaveAccessibleName('Notifications are muted')

    await events.click(muteButton()!)
    const menu = await screen.findByRole('menu')
    expect(menu).toHaveTextContent(/Muted until .*58/)
    await events.click(within(menu).getByRole('menuitem', { name: 'Unmute' }))

    expect(fakeSocket.sent('muteConversation')).toEqual([{ conversationId: dm('alice', 'bob'), mute: false }])
  })

  it('for good says just that', async () => {
    const events = await openBob(mutedSummary(null))

    await events.click(muteButton()!)

    expect((await screen.findByRole('menu')).textContent).toMatch(/^Muted\s*Unmute/)
  })

  it('that has run its time shows as not muted', async () => {
    await openBob(mutedSummary(Date.now() - 1000))

    expect(muteButton()).toHaveAccessibleName('Mute notifications')
    expect(chatButton('bob')).not.toHaveTextContent('Muted')
  })

  it('says why when the server refuses', async () => {
    const events = await openBob()
    await events.click(muteButton()!)
    await events.click(await screen.findByRole('menuitem', { name: 'For 1 hour' }))

    await answer('muteConversation', { ok: false, message: 'Unknown conversation' })

    const refusal = await screen.findByRole('alert')
    expect(refusal).toHaveTextContent('Unknown conversation')
    // Where anyone can see it: nothing else on screen would say that nothing happened.
    expect(refusal).not.toHaveClass('sr-only')
  })

  it('for a while stops showing as muted when the while is over, with nothing else happening', async () => {
    await openBob(mutedSummary(Date.now() + 400))
    expect(muteButton()).toHaveAccessibleName('Notifications are muted')
    expect(chatButton('bob')).toHaveTextContent('Muted')

    await waitFor(() => expect(muteButton()).toHaveAccessibleName('Mute notifications'), { timeout: 2000 })
    expect(chatButton('bob')).not.toHaveTextContent('Muted')
  })

  it('is not offered for a conversation the server does not hold yet', async () => {
    withPushOnServer()
    browserWithPush()
    const events = await signedIn()
    await events.click(personButton('bob'))
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(muteButton()).not.toBeInTheDocument()
  })

  it('is not offered where there are no notifications to mute', async () => {
    browserWithPush()
    const events = await signedIn([withBob()])
    await events.click(chatButton('bob'))
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(muteButton()).not.toBeInTheDocument()
  })
})

describe('a tapped notification', () => {
  const withCarol = () => conversation('alice', 'carol', { last: message('carol', 'alice', 'from carol') })

  it('opens its conversation in the app that is already open', async () => {
    const browser = browserWithPush({ permission: 'granted' })
    await signedIn([withBob(), withCarol()])
    expect(screen.queryByRole('log')).not.toBeInTheDocument()

    browser.workerSays({ type: 'open-conversation', conversationId: dm('alice', 'carol') })

    expect(await screen.findByRole('textbox', { name: 'Message carol' })).toBeInTheDocument()
    expect(fakeSocket.sent('getHistory')).toEqual([{ conversationId: dm('alice', 'carol') }])

    // And again for another, and for the first once more.
    browser.workerSays({ type: 'open-conversation', conversationId: dm('alice', 'bob') })
    expect(await screen.findByRole('textbox', { name: 'Message bob' })).toBeInTheDocument()
    browser.workerSays({ type: 'open-conversation', conversationId: dm('alice', 'carol') })
    expect(await screen.findByRole('textbox', { name: 'Message carol' })).toBeInTheDocument()
  })

  it.each([
    ['a conversation that is not the user’s', { type: 'open-conversation', conversationId: 'dm:someone::else' }],
    ['something else entirely', { type: 'reload' }],
    ['nothing', null],
    ['an id that is not text', { type: 'open-conversation', conversationId: { $ne: '' } }],
  ])('opens nothing for %s', async (_what, data) => {
    const browser = browserWithPush({ permission: 'granted' })
    await signedIn([withBob()])

    browser.workerSays(data)
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(screen.queryByRole('log')).not.toBeInTheDocument()
    expect(listedChats()).toEqual(['bob'])
  })

  it('for a conversation the page does not hold yet opens it when it arrives', async () => {
    const browser = browserWithPush({ permission: 'granted' })
    await signedIn([withBob()])

    browser.workerSays({ type: 'open-conversation', conversationId: dm('alice', 'carol') })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(screen.queryByRole('log')).not.toBeInTheDocument()
    serverSays('conversationUpdated', { conversation: withCarol() })

    expect(await screen.findByRole('textbox', { name: 'Message carol' })).toBeInTheDocument()
  })

  it('on a page whose connection had lapsed opens it once the server has listed it again', async () => {
    const browser = browserWithPush({ permission: 'granted' })
    await signedIn([withBob()])
    disconnect()

    browser.workerSays({ type: 'open-conversation', conversationId: dm('alice', 'carol') })
    connectAs('socket-2')
    serverSays('loggedin', asAccount('alice', [withBob(), withCarol()]))

    expect(await screen.findByRole('textbox', { name: 'Message carol' })).toBeInTheDocument()
  })

  it('stops waiting once the server has listed the conversations afresh without it', async () => {
    const browser = browserWithPush({ permission: 'granted' })
    await signedIn([withBob()])
    disconnect()
    browser.workerSays({ type: 'open-conversation', conversationId: dm('alice', 'carol') })
    connectAs('socket-2')
    serverSays('loggedin', asAccount('alice', [withBob()]))
    await new Promise(resolve => setTimeout(resolve, 30))

    // It turns up later, for a reason of its own: nothing jumps open.
    serverSays('conversationUpdated', { conversation: withCarol() })
    await waitFor(() => expect(listedChats()).toContain('carol'))

    expect(screen.queryByRole('log')).not.toBeInTheDocument()
  })

  it('that opened the app opens its conversation once signed in, and leaves the address clean', async () => {
    window.history.replaceState(null, '', `/?c=${encodeURIComponent(dm('alice', 'bob'))}&other=1#here`)
    window.localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ username: 'alice', session: 'device-session' }))
    renderApp()
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe('/?other=1#here')
    expect(screen.queryByRole('log')).not.toBeInTheDocument()

    serverSays('loggedin', asAccount('alice', [withBob()]))

    expect(await screen.findByRole('textbox', { name: 'Message bob' })).toBeInTheDocument()
    serverSays('history', { conversationId: dm('alice', 'bob'), messages: [message('bob', 'alice', 'hello')], hasMore: false })
    expect(messages()).toEqual(['hello'])
  })

  it('that names a made-up conversation in the address opens nothing', async () => {
    window.history.replaceState(null, '', '/?c=dm:nobody::nowhere')
    await signedIn([withBob()])
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(window.location.search).toBe('')
    expect(screen.queryByRole('log')).not.toBeInTheDocument()
    expect(listedChats()).toEqual(['bob'])
  })
})

describe('the number on the app’s icon', () => {
  it('follows the unread total, where the platform has one', async () => {
    const setAppBadge = vi.fn(async () => {})
    const clearAppBadge = vi.fn(async () => {})
    define(navigator, 'setAppBadge', setAppBadge)
    define(navigator, 'clearAppBadge', clearAppBadge)
    renderApp()
    const events = await loginAs('alice', [user('bob')], [conversation('alice', 'bob', { last: message('bob', 'alice', 'hello'), unreadCount: 3 })])

    expect(setAppBadge).toHaveBeenLastCalledWith(3)

    await events.click(chatButton('bob'))
    await waitFor(() => expect(clearAppBadge).toHaveBeenCalled())
  })
})

// ---------- the service worker
//
// public/sw.js is a plain script, served as it is. It is run here against a stand-in for
// the worker's `self`, and its two handlers are called with made-up events.

type Port = { postMessage: (answer: unknown) => void }
/** A window of the app, as the worker sees it; `inUse` is what its page answers when asked (`undefined`: nothing). */
const appWindow = (focused: boolean, visibilityState: string, inUse?: boolean, callsOver: string[] = []) => ({
  focused,
  visibilityState,
  postMessage: vi.fn((data: { type?: string; callId?: string }, ports: Port[] = []) => {
    if (data.type === IN_USE && inUse !== undefined) ports[0]?.postMessage(inUse)
    if (data.type === CALL_OVER) ports[0]?.postMessage(callsOver.includes(data.callId ?? ''))
  }),
})

/**
 * `replaces: false` is a browser that does not put a notification in the place of the one
 * with its tag (an iPhone): the old one stays on screen, and is no longer listed.
 */
const worker = (
  windows: { focused: boolean; visibilityState: string; focus?: () => Promise<unknown>; postMessage?: (data: never, ports?: never) => void }[] = [],
  { replaces = true } = {},
) => {
  const listeners = new Map<string, (event: never) => void>()
  type Shown = { title: string; options: { tag: string; body: string; data: unknown }; data: unknown; close: ReturnType<typeof vi.fn> }
  /** Everything ever shown, in order. */
  const showing: Shown[] = []
  /** What the browser lists now: one per tag, until closed. */
  let live: Shown[] = []
  /** What is on screen now. */
  let visible: Shown[] = []
  const self = {
    addEventListener: (type: string, listener: (event: never) => void) => listeners.set(type, listener),
    skipWaiting: vi.fn(),
    clients: {
      claim: vi.fn(async () => {}),
      matchAll: vi.fn(async () => windows),
      openWindow: vi.fn(async () => null),
    },
    registration: {
      showNotification: vi.fn(async (title: string, options: { tag: string; body: string; data: unknown }) => {
        const shown: Shown = { title, options, data: options.data, close: vi.fn(() => {
          live = live.filter(each => each !== shown)
          visible = visible.filter(each => each !== shown)
        }) }
        showing.push(shown)
        live = [...live.filter(each => each.options.tag !== options.tag), shown]
        visible = [...visible.filter(each => !replaces || each.options.tag !== options.tag), shown]
      }),
      getNotifications: vi.fn(async ({ tag }: { tag: string }) => live.filter(notification => notification.options.tag === tag)),
    },
  }
  // eslint-disable-next-line no-new-func
  new Function('self', workerSource)(self)

  /** Delivers an event and waits for everything the worker asked to be waited for. */
  const deliver = async (type: string, event: object) => {
    const waited: Promise<unknown>[] = []
    listeners.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => waited.push(promise) } as never)
    await Promise.all(waited)
  }
  const push = (payload: unknown) =>
    deliver('push', { data: payload === undefined ? null : { json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload) } })
  const tap = (data: unknown) => {
    const notification = { data, close: vi.fn() }
    return deliver('notificationclick', { notification }).then(() => notification)
  }
  return { self, showing, push, tap, deliver, onScreen: () => visible.map(shown => `${shown.title}: ${shown.options.body}`) }
}

describe('the service worker', () => {
  const PUSH = { conversationId: 'dm:a::b', messageId: 'm1', title: 'bob', body: 'are you there?', tag: 'dm:a::b' }
  const WITHDRAWN = { ...PUSH, body: 'Message deleted', withdrawn: true }

  it('shows a push as a notification that remembers its conversation', async () => {
    const { self, push } = worker()

    await push(PUSH)

    expect(self.registration.showNotification).toHaveBeenCalledWith('bob', {
      body: 'are you there?', tag: 'dm:a::b', renotify: true, icon: '/icon-192.png', data: { conversationId: 'dm:a::b', messageId: 'm1' },
    })
  })

  it.each([
    ['nothing', undefined],
    ['something that is not JSON', 'not json{'],
    ['something with no title', { body: 'x' }],
    ['a title that is not text', { title: { a: 1 }, body: 'x' }],
  ])('shows a notification even for a push that carries %s: every push must show one', async (_what, payload) => {
    const { self, push } = worker()

    await push(payload)

    expect(self.registration.showNotification).toHaveBeenCalledTimes(1)
    expect(self.registration.showNotification).toHaveBeenCalledWith('Strive Chat', expect.objectContaining({
      body: 'Updated in the background', tag: 'strive-chat', data: { conversationId: null, messageId: null },
    }))
  })

  it('takes the notification away again if the app turns out to be in front of someone', async () => {
    const front = appWindow(true, 'visible', true)
    const { showing, push } = worker([appWindow(false, 'visible', true), front])

    await push(PUSH)

    expect(showing).toHaveLength(1)
    expect(showing[0].close).toHaveBeenCalledTimes(1)
    // (Asked in the words the page listens for: the worker cannot import them.)
    expect(front.postMessage.mock.calls[0][0]).toEqual({ type: IN_USE })
  })

  it.each([
    ['is open but behind another window', [appWindow(false, 'visible', true)]],
    ['is open in a hidden tab', [appWindow(true, 'hidden', true)]],
    ['is in front on a computer nobody is at', [appWindow(true, 'visible', false)]],
    ['is in front, in a page that does not answer', [appWindow(true, 'visible')]],
    ['is closed', []],
  ])('leaves the notification up while the app %s', async (_what, windows) => {
    const { showing, push } = worker(windows)

    await push(PUSH)

    expect(showing[0].close).not.toHaveBeenCalled()
  })

  it('leaves a test notification up even with the app in front: it was asked for', async () => {
    const { showing, push } = worker([appWindow(true, 'visible', true)])

    await push({ title: 'Strive Chat', body: 'Notifications are working on this device.', tag: 'test', test: true })

    expect(showing[0].close).not.toHaveBeenCalled()
  })

  it('puts “Message deleted” in the place of the notification of a message that was deleted, quietly', async () => {
    const { self, push, onScreen } = worker()
    await push(PUSH)

    await push(WITHDRAWN)

    expect(onScreen()).toEqual(['bob: Message deleted'])
    expect(self.registration.showNotification).toHaveBeenLastCalledWith('bob', {
      body: 'Message deleted', tag: 'dm:a::b', renotify: false, silent: true, icon: '/icon-192.png',
      data: { conversationId: 'dm:a::b', messageId: 'm1' },
    })
  })

  it.each([
    ['a later message', { ...PUSH, messageId: 'm2', body: 'hello?' }, 'bob: hello?'],
    ['“Message deleted”', WITHDRAWN, 'bob: Message deleted'],
  ])('leaves one notification, of %s, in a browser that does not replace by tag', async (_what, next, left) => {
    const { push, onScreen } = worker([], { replaces: false })
    await push(PUSH)

    await push(next)

    expect(onScreen()).toEqual([left])
  })

  it('leaves a later message’s notification alone when an earlier message is deleted', async () => {
    const { self, push, onScreen } = worker()
    await push(PUSH)
    await push({ ...PUSH, messageId: 'm2', body: 'hello?' })

    await push(WITHDRAWN)

    expect(onScreen()).toEqual(['bob: hello?'])
    // (Something was shown all the same, as every push must — and taken away at once.)
    expect(self.registration.showNotification).toHaveBeenCalledTimes(3)
  })

  it('shows nothing that stays for a deleted message whose notification is not on screen', async () => {
    const { self, push, onScreen } = worker()

    await push(WITHDRAWN)

    expect(self.registration.showNotification).toHaveBeenCalledTimes(1)
    expect(onScreen()).toEqual([])
  })

  describe('for a call', () => {
    const CALL = { conversationId: 'dm:a::b', messageId: null, title: 'bob', tag: 'call:dm:a::b', callId: 'c1' }
    const INCOMING = { ...CALL, body: 'Incoming call', call: 'incoming' }
    const MISSED = { ...CALL, body: 'Missed call', call: 'missed' }
    const OVER = { ...CALL, body: 'Call ended', call: 'over' }

    it('shows one that is ringing until it is dealt with — even with the app in front, and beside a message’s', async () => {
      const { self, push, onScreen } = worker([appWindow(true, 'visible', true)])
      await push({ ...PUSH, test: true })

      await push(INCOMING)

      expect(onScreen()).toEqual(['bob: are you there?', 'bob: Incoming call'])
      expect(self.registration.showNotification).toHaveBeenLastCalledWith('bob', {
        body: 'Incoming call', tag: 'call:dm:a::b', renotify: true, requireInteraction: true, icon: '/icon-192.png',
        data: { conversationId: 'dm:a::b', messageId: null, callId: 'c1', ringing: true },
      })
    })

    it('does not show one that arrives after the call was dealt with at a page here', async () => {
      const { self, push, onScreen } = worker([appWindow(true, 'visible', true, ['c1'])])

      await push(INCOMING)

      expect(onScreen()).toEqual([])
      expect(self.registration.showNotification).toHaveBeenCalledTimes(1)
      // (Another call is another matter.)
      await push({ ...INCOMING, callId: 'c2' })
      expect(onScreen()).toEqual(['bob: Incoming call'])
    })

    it('keeps “Missed call” when a later call rings and is answered on another device', async () => {
      const { push, onScreen } = worker()
      await push(INCOMING)
      await push(MISSED)

      await push({ ...INCOMING, callId: 'c2' })
      expect(onScreen()).toEqual(['bob: Missed call', 'bob: Incoming call'])
      await push({ ...OVER, callId: 'c2' })

      expect(onScreen()).toEqual(['bob: Missed call'])
    })

    it.each([
      ['missed', 'Missed call', ['bob: Incoming call', 'bob: Missed call']],
      ['over', 'Call ended', ['bob: Incoming call']],
    ])('leaves a later call ringing when an earlier one turns out %s', async (call, body, left) => {
      const { push, onScreen } = worker()
      await push({ ...INCOMING, callId: 'c2' })

      await push({ ...CALL, body, call })

      expect(onScreen()).toEqual(left)
    })

    it('says “Missed call” in its place, quietly', async () => {
      const { self, push, onScreen } = worker()
      await push(INCOMING)

      await push(MISSED)

      expect(onScreen()).toEqual(['bob: Missed call'])
      expect(self.registration.showNotification).toHaveBeenLastCalledWith('bob', expect.objectContaining({ renotify: false, silent: true }))
    })

    it('says nothing of a missed call to someone who is at the app, where the conversation says it', async () => {
      const { push, onScreen } = worker([appWindow(true, 'visible', true)])
      await push(INCOMING)

      await push(MISSED)

      expect(onScreen()).toEqual([])
    })

    it('takes it away when the call was answered or declined on another device', async () => {
      const { self, push, onScreen } = worker()
      await push(INCOMING)

      await push(OVER)

      expect(onScreen()).toEqual([])
      // (Something was shown all the same, as every push must.)
      expect(self.registration.showNotification).toHaveBeenCalledTimes(2)
    })

    it('opens the conversation of the call when tapped', async () => {
      const { self, tap } = worker()

      await tap({ conversationId: 'dm:a::b', messageId: null })

      expect(self.clients.openWindow).toHaveBeenCalledWith('/?c=dm%3Aa%3A%3Ab')
    })
  })

  it('on a tap brings the open app forward and tells it which conversation', async () => {
    const hidden = { focused: false, visibilityState: 'hidden', focus: vi.fn(async () => {}), postMessage: vi.fn() }
    const visible = { focused: false, visibilityState: 'visible', focus: vi.fn(async () => {}), postMessage: vi.fn() }
    const { self, tap } = worker([hidden, visible])

    const notification = await tap({ conversationId: 'dm:a::b' })

    expect(notification.close).toHaveBeenCalledTimes(1)
    // (In the words the page listens for: the worker cannot import them.)
    expect(visible.postMessage).toHaveBeenCalledWith({ type: OPEN_CONVERSATION, conversationId: 'dm:a::b' })
    expect(visible.focus).toHaveBeenCalledTimes(1)
    expect(hidden.postMessage).not.toHaveBeenCalled()
    expect(self.clients.openWindow).not.toHaveBeenCalled()
  })

  it('still tells the app when the browser will not bring its window forward', async () => {
    const only = { focused: false, visibilityState: 'hidden', focus: vi.fn(async () => { throw new Error('not allowed') }), postMessage: vi.fn() }
    const { tap } = worker([only])

    await tap({ conversationId: 'dm:a::b' })

    expect(only.postMessage).toHaveBeenCalledTimes(1)
  })

  it('on a tap with the app closed opens it at the conversation', async () => {
    const { self, tap } = worker()

    await tap({ conversationId: 'group:1 & 2' })
    await tap({ conversationId: null })
    await tap(undefined)

    expect(self.clients.openWindow.mock.calls).toEqual([[`/?${CONVERSATION_PARAM}=group%3A1%20%26%202`], ['/'], ['/']])
  })

  it('takes over at once, and keeps no copy of anything', async () => {
    const { self, deliver } = worker()

    await deliver('install', {})
    await deliver('activate', {})

    expect(self.skipWaiting).toHaveBeenCalledTimes(1)
    expect(self.clients.claim).toHaveBeenCalledTimes(1)
    // (No cache, and no request answered: the app is always the server's own.)
    expect(workerSource).not.toMatch(/caches\.|addEventListener\('fetch'/)
  })
})
