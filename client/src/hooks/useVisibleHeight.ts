import { useEffect, type RefObject } from 'react'

/** Less than this missing from the window is a toolbar coming or going, not a keyboard. */
const KEYBOARD_AT_LEAST = 120

/** How long after a field takes the focus the page is looked at once more: the keyboard's own sliding takes about this. */
const AFTER_FOCUS_MS = 350

/** The custom property that holds how tall the part of the page not under a keyboard is. */
export const VISIBLE_HEIGHT = '--visible-height'

/**
 * Keeps the app inside what can be seen of the page while a phone's keyboard is up.
 *
 * A keyboard covers the bottom of the page without making the page any shorter, and the browser then
 * slides the whole page up to bring the box being typed in into view — the header and the first
 * messages with it. Instead, the height that is left is put in a custom property the app's outermost
 * element takes its height from, and the page is put back where it was: the header stays, the
 * conversation is the part that gets shorter, and the message box sits on the keyboard.
 *
 * Without a keyboard the property is not set, and the element is as tall as its own classes say.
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
    const follow = () => {
      // (Zoomed in with two fingers, less is seen too — and that is not a keyboard.)
      const covered = Math.abs(seen.scale - 1) < 0.01 && window.innerHeight - seen.height >= KEYBOARD_AT_LEAST
      if (!covered) {
        root.style.removeProperty(VISIBLE_HEIGHT)
        return
      }
      root.style.setProperty(VISIBLE_HEIGHT, `${Math.round(seen.height)}px`)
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
    }
  }, [shell])
}
