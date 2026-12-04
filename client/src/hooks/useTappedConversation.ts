import { useEffect, useRef, useState, type Dispatch } from 'react'
import type { ChatAction, ChatState } from '@/lib/chatState'
import { forgetConversationFromAddress, onNotificationTapped, takeConversationFromAddress } from '@/lib/push'

/** How long a tapped notification's conversation is waited for, if the page does not hold it yet. */
const WANTED_FOR_MS = 15_000

/**
 * Opens the conversation a notification was tapped for: the one the page was opened at
 * (`/?c=…`), or one the service worker names while the app is open. Opened once logged
 * in, and only if it is one of the user's own, as the server lists them: a made-up
 * address opens nothing.
 *
 * A page that was put away may not hold it yet (its connection lapsed, and the message
 * is the first of a new conversation): then it is waited for — until the server has
 * listed the user's conversations afresh without it, or a little while has passed.
 */
export const useTappedConversation = (state: ChatState, dispatch: Dispatch<ChatAction>) => {
  // (An object of its own each time: the same conversation can be asked for again.)
  // `since`: how many logins there had been; `until`: when it stops being waited for.
  const [wanted, setWanted] = useState<{ conversationId: string; since: number; until: number } | null>(() => {
    const conversationId = takeConversationFromAddress()
    return conversationId === null ? null : { conversationId, since: 0, until: Infinity }
  })
  const dealtWith = useRef<object | null>(null)
  const logins = useRef(0)

  useEffect(
    () => onNotificationTapped(conversationId =>
      setWanted({ conversationId, since: logins.current, until: Date.now() + WANTED_FOR_MS })),
    [],
  )

  useEffect(() => {
    logins.current = state.loginCount
    if (wanted === null || wanted === dealtWith.current || state.phase !== 'loggedIn') return
    const { conversationId, since, until } = wanted
    const held = state.threads[conversationId]?.summary != null
    if (!held && state.loginCount <= since && Date.now() < until) return
    dealtWith.current = wanted
    forgetConversationFromAddress()
    if (held) dispatch({ type: 'conversationSelected', conversationId })
  }, [wanted, state.phase, state.threads, state.loginCount, dispatch])
}
