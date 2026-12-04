import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  disablePush, dismissPushOffer, enablePush, keepPushCurrent, pushOfferDismissed, pushPermission, pushRememberedFor, pushSupport,
} from '@/lib/push'
import { ask } from '@/lib/request'

/**
 * Notifications on this device:
 * - `unavailable`: nothing to offer — the server sends none, or the user is a guest;
 * - `ios-tab`: an iPhone or iPad whose browser offers them only to an app on the Home Screen;
 * - `unsupported`: a browser that cannot show any;
 * - `blocked`: refused in the browser's settings, where only the user can change it;
 * - `off` / `on`.
 */
export type PushState = 'unavailable' | 'ios-tab' | 'unsupported' | 'blocked' | 'off' | 'on'

interface PushOptions {
  /** The key the server signs its pushes with; `null` where it sends none. */
  publicKey: string | null
  /** The account that is signed in; `null` for a guest, or nobody. */
  account: string | null
  /** Logged in and connected. */
  online: boolean
  /** Goes up with each login. */
  loginCount: number
}

// What can be said before asking anyone: everything but whether a subscription is held.
const stateWithout = (publicKey: string | null, account: string | null): Exclude<PushState, 'on'> => {
  if (publicKey === null || account === null) return 'unavailable'
  const support = pushSupport()
  if (support !== 'supported') return support
  return pushPermission() === 'denied' ? 'blocked' : 'off'
}

/**
 * Whether this device gets notifications, and turning that on and off. The subscription
 * belongs to the account's session on this device: it is kept current at every login,
 * and ends, on the server, when the device is signed out.
 */
export const usePush = ({ publicKey, account, online, loginCount }: PushOptions) => {
  // Whether a subscription is held — as found out for one login of one account: what was
  // true of the last one says nothing about this one.
  const session = online && account !== null && publicKey !== null ? `${account}|${publicKey}|${loginCount}` : null
  const [held, setHeld] = useState<{ session: string | null; on: boolean }>({ session: null, on: false })
  // Until that is found out (while offline, during a login, when the server gave no
  // answer) they are taken to be as this browser remembers them: on, if they were turned
  // on here for this account and are still allowed.
  const on = session !== null && held.session === session
    ? held.on
    : account !== null && pushSupport() === 'supported' && pushRememberedFor(account) && pushPermission() === 'granted'
  const setOn = useCallback((next: boolean) => setHeld({ session, on: next }), [session])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Whether the offer to turn them on has been answered, or waved away, on this browser.
  const [offered, setOffered] = useState(pushOfferDismissed)
  // (Asked again whenever something is drawn: the permission can change behind the page's back.)
  const base = stateWithout(publicKey, account)
  const state: PushState = base === 'off' && on ? 'on' : base

  useEffect(() => {
    if (session === null || account === null || publicKey === null || pushSupport() !== 'supported') return
    let current = true
    void keepPushCurrent(account, publicKey).then(kept => {
      if (current && kept !== null) setOn(kept)
    })
    return () => {
      current = false
    }
  }, [session, account, publicKey, setOn])

  const settle = useCallback(() => {
    dismissPushOffer()
    setOffered(true)
  }, [])

  /** Must be called straight from a tap: the browser asks for permission only then. */
  const enable = useCallback(async () => {
    if (account === null || publicKey === null) return
    setBusy(true)
    setError(null)
    const outcome = await enablePush(account, publicKey)
    setBusy(false)
    setOn(outcome.ok)
    // Whatever the answer, the question has been put: it is not put again by itself.
    settle()
    // (A refusal shows as `blocked`; a question closed unanswered needs no words.)
    if (!outcome.ok && outcome.reason === 'failed') setError(outcome.message)
  }, [account, publicKey, settle, setOn])

  const disable = useCallback(async () => {
    setBusy(true)
    setError(null)
    await disablePush()
    setBusy(false)
    setOn(false)
  }, [setOn])

  /** Asks the server to send this device a notification. Resolves to whether it was sent. */
  const test = useCallback(async () => {
    setBusy(true)
    setError(null)
    const answer = await ask('push:test', {})
    setBusy(false)
    if (answer.ok) return true
    setError(answer.message)
    // The server no longer holds this device's subscription: it is not on.
    if (answer.expired === true) setOn(false)
    return false
  }, [setOn])

  return useMemo(
    () => ({ state, busy, error, offered, enable, disable, test, dismissOffer: settle }),
    [state, busy, error, offered, enable, disable, test, settle],
  )
}

export type Push = ReturnType<typeof usePush>
