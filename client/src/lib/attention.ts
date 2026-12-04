import { ask } from '@/lib/request'

/** How long after a statement the server did not take it is made again. */
export const ATTENTION_RETRY_MS = 3000

/** Whether this page is in front of someone: visible, in the window that has focus. */
export const isInFront = () => document.visibilityState === 'visible' && document.hasFocus()

/**
 * Tells the server whether this page is in front of someone — visible, in the window
 * that has focus — which is what decides whether a message is worth a notification.
 * Said only while logged in, and only when it changes.
 *
 * Sent from the event itself rather than after the next render: a phone gives a page
 * that is being put away very little time to say anything.
 */
export const createAttentionReporter = () => {
  let visible = true
  let online = false
  // What the server was last told, on this connection — `null` when that is not known:
  // it was told something and did not take it.
  let told: boolean | null = true
  // Goes up with everything said, and with each login: an answer to anything but the
  // latest statement changes nothing.
  let latest = 0
  let retry: ReturnType<typeof setTimeout> | undefined

  const tell = () => {
    if (!online || told === visible) return
    told = visible
    latest += 1
    const said = latest
    clearTimeout(retry)
    void ask('setAttention', { visible }).then(answer => {
      if (answer.ok || said !== latest || !online) return
      // Refused (too many at once) or unanswered: the server may believe either, and
      // what it believes decides whether this person is sent notifications at all.
      retry = setTimeout(() => {
        if (said !== latest || !online) return
        told = null
        tell()
      }, ATTENTION_RETRY_MS)
    })
  }

  return {
    /** The page came to the front, or went behind something. */
    look(next: boolean) {
      visible = next
      tell()
    },
    /** Logged in, on a connection the server has not been told anything on: it takes a new one to be looked at. */
    loggedIn() {
      online = true
      told = true
      latest += 1
      clearTimeout(retry)
      tell()
    },
    loggedOut() {
      online = false
      clearTimeout(retry)
    },
  }
}
