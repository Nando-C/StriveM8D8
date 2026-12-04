import { useEffect, useState } from 'react'

/** The longest a browser's timer can wait. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

/**
 * Draws the component again when the next of these moments passes: for whatever is
 * shown "until" a time (a mute for an hour), which nothing else would take off the screen.
 */
export const useLapse = (times: readonly (number | null | undefined)[]) => {
  const [lapsed, setLapsed] = useState(0)
  // (The moments themselves, not the list they came in: that is a new one at every render.)
  const moments = times.filter(time => typeof time === 'number').join(',')

  useEffect(() => {
    const now = Date.now()
    const ahead = moments.split(',').filter(Boolean).map(Number).filter(time => time > now)
    if (ahead.length === 0) return
    const timer = setTimeout(() => setLapsed(count => count + 1), Math.min(Math.min(...ahead) - now, LONGEST_TIMER_MS) + 50)
    return () => clearTimeout(timer)
  }, [moments, lapsed])
}
