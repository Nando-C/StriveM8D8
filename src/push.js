import { Agent } from 'node:https'
import { sendNotification } from 'web-push'

// Push notifications: reaching a browser whose page is closed.
//
// A browser that subscribes is given an address at its vendor's push service. Whatever
// this server sends there — encrypted for that browser, signed with the deployment's own
// key pair (VAPID) — the service passes on, and the browser wakes the app's service
// worker with it. No account with anyone is involved, and the push services cannot read
// what they carry.

// The push services there are: Chrome and what is built on it, Firefox, Edge, Safari.
// A subscription is an address this server will make requests to, and it comes from a
// client — so it is believed only if it is at one of these.
const PUSH_HOSTS = [
    /^fcm\.googleapis\.com$/,
    // (Chrome hands some people an address at a host of this kind instead.)
    /^jmt\d+\.google\.com$/,
    /^updates\.push\.services\.mozilla\.com$/,
    /^[a-z0-9-]+\.notify\.windows\.com$/,
    /^[a-z0-9-]+\.push\.apple\.com$/,
]
const MAX_ENDPOINT_LENGTH = 1000

/** Whether `value` is an address at a known push service: https, its usual port, nothing else in it. */
export const isPushEndpoint = value => {
    if (typeof value !== 'string' || value.length > MAX_ENDPOINT_LENGTH) return false
    try {
        const url = new URL(value)
        return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' &&
            PUSH_HOSTS.some(host => host.test(url.hostname))
    } catch {
        return false
    }
}

/** A key as the push standard writes it: so many bytes, in URL-safe base64 without padding. */
export const isPushKey = (value, bytes) =>
    typeof value === 'string' && value.length <= 200 && /^[A-Za-z0-9_-]+$/.test(value) &&
    Buffer.from(value, 'base64url').length === bytes

/** How long a push service is given to take one. */
const SEND_TIMEOUT_MS = 10_000
const MAX_CONNECTIONS_PER_HOST = 16

/**
 * What sends a push: `send(subscription, payload, { ttlSeconds, urgency, topic })`, where
 * `subscription` is `{ endpoint, keys: { p256dh, auth } }` and `payload` an object.
 * It never throws. Resolves to `{ ok: true }`, or `{ ok: false, status, gone }` — `gone`
 * when the push service says the subscription no longer exists (it is then to be deleted).
 *
 * `vapid` is `{ publicKey, privateKey, subject }`; the private key goes nowhere but into
 * the signature.
 */
export const createPushSender = vapid => {
    // Connections to the push services are kept and used again — a message to a group is
    // many pushes to very few hosts — and only so many are open at once.
    const agent = new Agent({ keepAlive: true, maxSockets: MAX_CONNECTIONS_PER_HOST })
    return async (subscription, payload, { ttlSeconds, urgency = 'normal', topic } = {}) => {
        try {
            await sendNotification(subscription, JSON.stringify(payload), {
                vapidDetails: vapid, TTL: ttlSeconds, urgency, topic, timeout: SEND_TIMEOUT_MS, agent,
            })
            return { ok: true }
        } catch (error) {
            // (Its status only: the error itself carries the subscription's address.)
            const status = Number.isInteger(error?.statusCode) ? error.statusCode : null
            return { ok: false, status, gone: status === 404 || status === 410 }
        }
    }
}
