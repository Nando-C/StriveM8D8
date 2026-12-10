import { useEffect, type RefObject } from 'react'

/** Less than this missing from the window is a toolbar coming or going, not a keyboard. */
const KEYBOARD_AT_LEAST = 120

/** How long after a field takes the focus the page is looked at once more: the keyboard's own sliding takes about this. */
const AFTER_FOCUS_MS = 350

/** The custom property that holds how tall the part of the page not under a keyboard is. */
export const VISIBLE_HEIGHT = '--visible-height'
/** And the one that holds how far down the page that part begins: how far the browser has slid the page up. */
export const VISIBLE_TOP = '--visible-top'

/**
 * Keeps the app inside what can be seen of the page while a phone's keyboard is up.
 *
 * A keyboard covers the bottom of the page without making the page any shorter, and the browser then
 * slides the whole page up to bring the box being typed in into view — the header and the first
 * messages with it. Instead, the height that is left is put in a custom property the app's outermost
 * element takes its height from, and the page is put back where it was: the header stays, the
 * conversation is the part that gets shorter, and the message box sits on the keyboard. Where the
 * page cannot be put back (an iPhone), how far it was slid is held in a second property, and the
 * element moves down by that much: it stays exactly over the part that can be seen.
 *
 * Without a keyboard the property is not set, and the element is as tall as its own classes say.
 *
 * That element is `fixed`: the page behind it has nothing in it, so there is nothing to drag up and
 * down with a finger either.
 *
 * `shell` is that outermost element. The page is put back only while what is being typed in is
 * inside it: anything shown outside it (a dialog, a menu) does not get shorter, and there the
 * browser's sliding is what keeps the field in view.
 */
export const useVisibleHeight = (shell: RefObject<HTMLElement | null>) => {
  useEffect(() => {
    const seen = window.visualViewport
    if (seen == null) return
    const root = document.documentElement
    let holding = false
    const follow = () => {
      // (Zoomed in with two fingers, less is seen too — and that is not a keyboard.)
      const covered = Math.abs(seen.scale - 1) < 0.01 && window.innerHeight - seen.height >= KEYBOARD_AT_LEAST
      if (!covered) {
        // (Only what this put there: it looks again at every focus, and has nothing to take back then.)
        if (holding) {
          root.style.removeProperty(VISIBLE_HEIGHT)
          root.style.removeProperty(VISIBLE_TOP)
        }
        holding = false
        return
      }
      holding = true
      root.style.setProperty(VISIBLE_HEIGHT, `${Math.round(seen.height)}px`)
      // Safari on an iPhone slides what is seen without scrolling the page — there is then nothing
      // to scroll back, and asking does nothing. So the app, which is fixed to the window, goes
      // where the seen part of the window is.
      const top = Math.max(0, Math.round(seen.offsetTop))
      if (top > 0) root.style.setProperty(VISIBLE_TOP, `${top}px`)
      else root.style.removeProperty(VISIBLE_TOP)
      // The browser has slid the page up by now, or will as it scrolls the box into view.
      const typingInside = shell.current?.contains(document.activeElement) === true
      if (typingInside && (seen.offsetTop > 0 || window.scrollY > 0)) window.scrollTo(0, 0)
    }
    follow()
    // (The page itself being slid is told by the window, not by the visual viewport — and Safari
    // slides it a moment after the field has the focus, with nothing else said.)
    let later = 0
    const soon = () => {
      follow()
      window.clearTimeout(later)
      later = window.setTimeout(follow, AFTER_FOCUS_MS)
    }
    seen.addEventListener('resize', follow)
    seen.addEventListener('scroll', follow)
    window.addEventListener('scroll', follow)
    document.addEventListener('focusin', soon)
    return () => {
      window.clearTimeout(later)
      seen.removeEventListener('resize', follow)
      seen.removeEventListener('scroll', follow)
      window.removeEventListener('scroll', follow)
      document.removeEventListener('focusin', soon)
      root.style.removeProperty(VISIBLE_HEIGHT)
      root.style.removeProperty(VISIBLE_TOP)
    }
  }, [shell])
}
