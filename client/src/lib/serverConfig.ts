import { useEffect, useState } from 'react'

// Which ways in this deployment offers, from the server's `GET /config`. It is the one
// thing the client fetches over HTTP: it is needed before anyone is logged in, to decide
// what the entry screen shows. Everything else arrives over the socket.

export interface ServerConfig {
  /** Who may create an account. */
  signup: 'open' | 'invite' | 'closed'
  /** Whether a name alone is enough to get in. */
  guests: boolean
  /**
   * Push notifications: the public key a browser subscribes to, or `null` where the
   * deployment sends none.
   */
  push: string | null
}

/** What the public demo offers; assumed until the server says otherwise. */
export const DEFAULT_CONFIG: ServerConfig = { signup: 'open', guests: true, push: null }

const STORAGE_KEY = 'strive-chat.config'

const toConfig = (value: unknown): ServerConfig | null => {
  if (typeof value !== 'object' || value === null) return null
  const { signup, guests, push, vapidPublicKey } = value as Record<string, unknown>
  if ((signup !== 'open' && signup !== 'invite' && signup !== 'closed') || typeof guests !== 'boolean') return null
  // (A server from before notifications says nothing of them: none.)
  return { signup, guests, push: push === true && typeof vapidPublicKey === 'string' && vapidPublicKey !== '' ? vapidPublicKey : null }
}

// What is kept in this browser is a `ServerConfig`, not the server's answer: read as one.
const fromStorage = (value: unknown): ServerConfig | null => {
  const push = typeof value === 'object' && value !== null ? (value as Record<string, unknown>).push : null
  const config = toConfig(value)
  return config === null ? null : { ...config, push: typeof push === 'string' && push !== '' ? push : null }
}

// The last answer is remembered, so a returning visitor sees the right screen at once —
// the server may take a minute to wake before it can answer again.
const remembered = (): ServerConfig => {
  try {
    return fromStorage(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null')) ?? DEFAULT_CONFIG
  } catch {
    return DEFAULT_CONFIG
  }
}

export const useServerConfig = (): ServerConfig => {
  const [config, setConfig] = useState(remembered)

  useEffect(() => {
    const controller = new AbortController()
    fetch(`${import.meta.env.VITE_BACKEND_URL}/config`, { signal: controller.signal })
      .then(response => (response.ok ? response.json() : null))
      .then((body: unknown) => {
        const fresh = toConfig(body)
        if (fresh === null) return
        // (The same answer as last time is the same object: nothing is drawn again for it.)
        setConfig(known => (JSON.stringify(known) === JSON.stringify(fresh) ? known : fresh))
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh))
        } catch {
          // Not remembered; asked again next time.
        }
      })
      // Unreachable or aborted: carry on with what is already assumed.
      .catch(() => {})
    return () => controller.abort()
  }, [])

  return config
}
