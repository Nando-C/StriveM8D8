// The service worker. (What a push carries is `PushPayload` in src/types/protocol.ts.)
// It does two things: shows a notification when a push arrives, and
// opens the right conversation when one is tapped. It caches nothing and answers no
// request — the app is always the one the server has, never a copy kept here.

const APP_NAME = 'Strive Chat'

const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true })
const inFront = client => client.focused === true && client.visibilityState === 'visible'

// Whether somebody is actually at a window that is in front: only its page knows (a
// window can be in front on a computer nobody has touched for an hour — which is when
// the server sends a notification in the first place). A page that does not answer
// promptly is not taken to be in use: the notification stays.
const IN_USE_WAIT_MS = 500
const inUse = client => new Promise(resolve => {
  const { port1, port2 } = new MessageChannel()
  const answered = yes => {
    clearTimeout(timer)
    port1.close()
    resolve(yes)
  }
  const timer = setTimeout(() => answered(false), IN_USE_WAIT_MS)
  port1.onmessage = event => answered(event.data === true)
  client.postMessage({ type: 'in-use?' }, [port2])
})
const someoneIsThere = async () => (await Promise.all((await windows()).filter(inFront).map(inUse))).some(Boolean)

// A new version takes over at once: there is no cache for an old one to be serving.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

// Every push shows a notification: browsers require it, and withdraw a subscription
// whose pushes show nothing.
const onPush = async event => {
  let data = {}
  try {
    data = event.data?.json() ?? {}
  } catch {
    // Not something this app sent: said in general terms, below.
  }
  const known = typeof data.title === 'string' && data.title !== ''
  const tag = typeof data.tag === 'string' && data.tag !== '' ? data.tag : 'strive-chat'
  const about = {
    conversationId: typeof data.conversationId === 'string' ? data.conversationId : null,
    messageId: typeof data.messageId === 'string' ? data.messageId : null,
  }
  const title = known ? data.title : APP_NAME
  const body = known && typeof data.body === 'string' ? data.body : 'Updated in the background'

  const takeAway = async under => {
    for (const notification of await self.registration.getNotifications({ tag: under })) notification.close()
  }
  // What is already showing under a tag is closed first: a notification is meant to take
  // the place of the one with its tag, but an iPhone leaves the old one up beside the
  // new — and afterwards no longer says it is there, so it cannot be closed later.
  const show = async (under, how) => {
    await takeAway(under)
    await self.registration.showNotification(title, { body, tag: under, ...how, icon: '/icon-192.png', data: about })
  }

  // The message was deleted: its notification, if it is still the one showing, says so
  // instead of what the message said — quietly. If it is not (it was dismissed, or a
  // later message's has taken its place), there is nothing to put right; but a push
  // must show something, so it is shown apart from the others and taken away at once.
  if (data.withdrawn === true) {
    const showing = (await self.registration.getNotifications({ tag })).some(shown => shown.data?.messageId === about.messageId)
    const under = showing ? tag : `${tag}#withdrawn`
    await show(under, { renotify: false, silent: true })
    if (!showing) await takeAway(under)
    return
  }

  // One per conversation: a newer message replaces the notification, and alerts again.
  await show(tag, { renotify: true })
  // The app turned out to be in front of someone after all (the server's word on that
  // was a moment old): they are reading it there, so the notification is taken away again.
  if (data.test !== true && await someoneIsThere()) await takeAway(tag)
}
self.addEventListener('push', event => event.waitUntil(onPush(event)))

// A tap: the window that is open is brought forward and told which conversation to
// show; with none open, the app is opened at that conversation.
const onClick = async notification => {
  const conversationId = notification.data?.conversationId ?? null
  const open = await windows()
  const client = open.find(inFront) ?? open.find(candidate => candidate.visibilityState === 'visible') ?? open[0]
  if (client === undefined) {
    await self.clients.openWindow(conversationId === null ? '/' : `/?c=${encodeURIComponent(conversationId)}`)
    return
  }
  if (conversationId !== null) client.postMessage({ type: 'open-conversation', conversationId })
  // (Some browsers refuse to bring a window forward; the message has been sent either way.)
  await client.focus().catch(() => {})
}
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(onClick(event.notification))
})
