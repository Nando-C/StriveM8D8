import { ask } from '@/lib/request'
import type { PushSubscriptionPayload } from '@/types/protocol'

// Push notifications, as far as the browser is concerned: whether it can show any, asking
// its permission, and the subscription it holds — the address the server sends them to.
// Whose device this is, and what the screen shows of all this, is `usePush`.

/** Where the service worker is served from: the site's root, so that it covers the whole app. */
const WORKER_URL = '/sw.js'

const REMEMBERED_KEY = 'strive-chat.push'
const DISMISSED_KEY = 'strive-chat.push-asked'

/** What the service worker tells a page when a notification for a conversation was tapped. */
export const OPEN_CONVERSATION = 'open-conversation'
/** Where the app is opened at when none was open: `/?c=<conversationId>`. */
export const CONVERSATION_PARAM = 'c'

const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  // (An iPad says it is a Mac; a Mac has no touch screen.)
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

/** Whether the app runs from the Home Screen, in a window of its own. */
const isInstalled = () =>
  (navigator as { standalone?: boolean }).standalone === true || window.matchMedia('(display-mode: standalone)').matches

/**
 * Whether this browser can be sent notifications at all. `ios-tab`: it could, once the
 * app is added to the Home Screen — an iPhone or iPad offers push to nothing else.
 */
export const pushSupport = (): 'supported' | 'ios-tab' | 'unsupported' => {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'supported'
  return isIos() && !isInstalled() ? 'ios-tab' : 'unsupported'
}

/** What the user has told the browser: `default` is "not asked yet". */
export const pushPermission = (): NotificationPermission => Notification.permission

// ---------- what this browser remembers
//
// That notifications were turned on here, and for whom: the subscription is then kept
// current at each login without anyone being asked again. Not a credential.

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}
const write = (key: string, value: string | null) => {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // Not remembered: asked for again next time.
  }
}

export const pushRememberedFor = (username: string) => read(REMEMBERED_KEY) === username
/** Whether the user has already answered (or waved away) the offer to turn notifications on. */
export const pushOfferDismissed = () => read(DISMISSED_KEY) !== null
export const dismissPushOffer = () => write(DISMISSED_KEY, '1')

// ---------- the subscription

const keyBytes = (publicKey: string) => {
  const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0))
}

const sameBytes = (a: ArrayBuffer | null, b: Uint8Array) => {
  if (a === null) return false
  const bytes = new Uint8Array(a)
  return bytes.length === b.length && bytes.every((byte, index) => byte === b[index])
}

const registration = async () => {
  await navigator.serviceWorker.register(WORKER_URL)
  return navigator.serviceWorker.ready
}

// This browser's subscription to the server's key, made now if there is none (or if it
// was made for another key: the server's was replaced, and the old one can no longer be
// sent to).
const subscription = async (publicKey: string): Promise<PushSubscription> => {
  const { pushManager } = await registration()
  const key = keyBytes(publicKey)
  const existing = await pushManager.getSubscription()
  if (existing !== null) {
    if (sameBytes(existing.options.applicationServerKey, key)) return existing
    await existing.unsubscribe()
  }
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
}

const onWire = (held: PushSubscription): PushSubscriptionPayload | null => {
  const { endpoint, keys } = held.toJSON()
  if (typeof endpoint !== 'string' || typeof keys?.p256dh !== 'string' || typeof keys.auth !== 'string') return null
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

type PushOutcome =
  | { ok: true }
  /**
   * `blocked`: the browser refuses, for good. `dismissed`: the question was closed
   * unanswered. `unanswered`: the server did not say — it may well hold the subscription.
   */
  | { ok: false; reason: 'blocked' | 'dismissed' | 'failed' | 'unanswered'; message: string }

const FAILED = 'Notifications could not be turned on. Try again in a moment.'

// Subscribes this browser and tells the server. (Permission has been given by now.)
const subscribeFor = async (username: string, publicKey: string): Promise<PushOutcome> => {
  try {
    const wire = onWire(await subscription(publicKey))
    if (wire === null) return { ok: false, reason: 'failed', message: FAILED }
    const answer = await ask('push:subscribe', { subscription: wire })
    if (!answer.ok) return { ok: false, reason: answer.retryable === true ? 'unanswered' : 'failed', message: answer.message }
    write(REMEMBERED_KEY, username)
    return { ok: true }
  } catch {
    // (The push service out of reach, or a browser that offers push and then cannot.)
    return { ok: false, reason: 'failed', message: FAILED }
  }
}

/**
 * Turns notifications on for this device: asks the browser's permission — which it only
 * does in answer to a tap, so this must be called straight from one — then subscribes.
 */
export const enablePush = async (username: string, publicKey: string): Promise<PushOutcome> => {
  let permission: NotificationPermission
  try {
    permission = await Notification.requestPermission()
  } catch {
    return { ok: false, reason: 'failed', message: FAILED }
  }
  if (permission === 'denied') return { ok: false, reason: 'blocked', message: 'Notifications are blocked for this site in the browser’s settings.' }
  if (permission !== 'granted') return { ok: false, reason: 'dismissed', message: 'The browser’s question was closed without an answer.' }
  return subscribeFor(username, publicKey)
}

/**
 * At each login: if notifications were turned on here for this user and the browser still
 * allows them, the subscription is renewed if need be and the server told of it again —
 * a browser may replace or drop one whenever it likes. Resolves to whether they are on —
 * `null` when the server gave no answer, which says nothing either way.
 */
export const keepPushCurrent = async (username: string, publicKey: string): Promise<boolean | null> => {
  if (!pushRememberedFor(username) || pushPermission() !== 'granted') return false
  const outcome = await subscribeFor(username, publicKey)
  return outcome.ok ? true : outcome.reason === 'unanswered' ? null : false
}

// The subscription this browser holds, if any — without making a worker to ask.
const heldSubscription = async (): Promise<PushSubscription | null> =>
  (await (await navigator.serviceWorker.getRegistration(WORKER_URL))?.pushManager.getSubscription()) ?? null

/** Turns notifications off for this device: here, and on the server. */
export const disablePush = async (): Promise<void> => {
  write(REMEMBERED_KEY, null)
  try {
    const held = await heldSubscription()
    if (held === null) return
    await ask('push:unsubscribe', { endpoint: held.endpoint })
    await held.unsubscribe()
  } catch {
    // Forgotten here either way; the server lets go of it with the device's session.
  }
}

/**
 * The device is being signed out: the browser gives its subscription up, so that nothing
 * more can be pushed to it — whether or not the server hears of the sign-out (offline, it
 * does not, and would go on sending this browser the account's messages). That
 * notifications were on here is still remembered: signing in again turns them back on.
 */
export const dropPushSubscription = async (): Promise<void> => {
  if (pushSupport() !== 'supported') return
  try {
    await (await heldSubscription())?.unsubscribe()
  } catch {
    // Nothing more to be done from here.
  }
}

/** Takes down whatever notifications of the app are showing: it is being looked at now. */
export const clearNotifications = async (): Promise<void> => {
  if (pushSupport() !== 'supported') return
  try {
    const worker = await navigator.serviceWorker.getRegistration(WORKER_URL)
    for (const notification of (await worker?.getNotifications()) ?? []) notification.close()
  } catch {
    // They stay until dismissed.
  }
}

/** What the service worker asks a page about a call whose notification is arriving. */
export const CALL_OVER = 'call-over?'
// The calls this page has seen dealt with (answered, declined, ended): the last few.
const callsOver = new Set<string>()
const CALLS_REMEMBERED = 20

/**
 * A call has been answered, declined or ended at this page: the notification that says
 * it is ringing is taken down — that one only — and one that arrives late will not be shown.
 */
export const callDealtWith = async (callId: string): Promise<void> => {
  callsOver.add(callId)
  if (callsOver.size > CALLS_REMEMBERED) callsOver.delete(callsOver.values().next().value!)
  if (pushSupport() !== 'supported') return
  try {
    const worker = await navigator.serviceWorker.getRegistration(WORKER_URL)
    for (const notification of (await worker?.getNotifications()) ?? []) {
      const data = notification.data as { callId?: unknown; ringing?: unknown } | null
      if (data?.callId === callId && data.ringing === true) notification.close()
    }
  } catch {
    // It stays until dismissed.
  }
}

/** Answers the service worker's question — has this call been dealt with here? */
export const answerWhetherCallIsOver = (): (() => void) => {
  if (!('serviceWorker' in navigator)) return () => {}
  const worker = navigator.serviceWorker
  const onMessage = (event: MessageEvent) => {
    const data: unknown = event.data
    if (typeof data !== 'object' || data === null) return
    const { type, callId } = data as Record<string, unknown>
    if (type === CALL_OVER) event.ports[0]?.postMessage(typeof callId === 'string' && callsOver.has(callId))
  }
  worker.addEventListener('message', onMessage)
  return () => worker.removeEventListener('message', onMessage)
}

/** The number on the app's icon, where the platform has one. */
export const setAppBadge = (unread: number) => {
  const platform = navigator as Navigator & { setAppBadge?: (count: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
  const done = unread > 0 ? platform.setAppBadge?.(unread) : platform.clearAppBadge?.()
  // (Refused where the app is not installed: nothing to show, nothing to say.)
  done?.catch(() => {})
}

/**
 * The conversation the page was opened at by a notification (`/?c=…`), if any — taken
 * out of the address bar, so that a reload or a shared link does not carry it.
 */
export const takeConversationFromAddress = (): string | null => {
  const url = new URL(window.location.href)
  const conversationId = url.searchParams.get(CONVERSATION_PARAM)
  if (conversationId !== null) {
    url.searchParams.delete(CONVERSATION_PARAM)
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    // (Kept until it is used: in development React asks twice, and the address has it once.)
    fromAddress = conversationId === '' ? null : conversationId
  }
  return fromAddress
}

let fromAddress: string | null = null

/** The conversation the page was opened at has been dealt with. */
export const forgetConversationFromAddress = () => {
  fromAddress = null
}

/** What the service worker asks a page that is in front, before taking a notification away. */
export const IN_USE = 'in-use?'

/**
 * Answers the service worker's question — is somebody actually at this page? — with
 * `inUse()`. A window can be in front on a computer nobody is at; the worker cannot tell.
 */
export const answerWhetherInUse = (inUse: () => boolean): (() => void) => {
  if (!('serviceWorker' in navigator)) return () => {}
  const worker = navigator.serviceWorker
  const onMessage = (event: MessageEvent) => {
    const data: unknown = event.data
    if (typeof data === 'object' && data !== null && (data as Record<string, unknown>).type === IN_USE) event.ports[0]?.postMessage(inUse())
  }
  worker.addEventListener('message', onMessage)
  return () => worker.removeEventListener('message', onMessage)
}

/** Calls `open` with a conversation's id whenever its notification is tapped while the app is open. */
export const onNotificationTapped = (open: (conversationId: string) => void): (() => void) => {
  if (!('serviceWorker' in navigator)) return () => {}
  const worker = navigator.serviceWorker
  const onMessage = (event: MessageEvent) => {
    const data: unknown = event.data
    if (typeof data !== 'object' || data === null) return
    const { type, conversationId } = data as Record<string, unknown>
    if (type === OPEN_CONVERSATION && typeof conversationId === 'string') open(conversationId)
  }
  worker.addEventListener('message', onMessage)
  return () => worker.removeEventListener('message', onMessage)
}
