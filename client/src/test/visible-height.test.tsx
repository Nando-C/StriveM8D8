import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useVisibleHeight, VISIBLE_HEIGHT, VISIBLE_TOP } from '@/hooks/useVisibleHeight'

/** What a browser says can be seen of the page; a keyboard makes it shorter and may slide it. */
const visualViewport = (height: number) => {
  const seen = Object.assign(new EventTarget(), { height, scale: 1, offsetTop: 0 })
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: seen })
  return {
    becomes: (change: Partial<{ height: number; scale: number; offsetTop: number }>, event = 'resize') => {
      Object.assign(seen, change)
      seen.dispatchEvent(new Event(event))
    },
  }
}
/** The app's outermost element, with the box being typed in inside it. */
const shell = { current: document.createElement('div') }
const box = shell.current.appendChild(document.createElement('textarea'))
document.body.appendChild(shell.current)

const held = () => document.documentElement.style.getPropertyValue(VISIBLE_HEIGHT)

describe('the height left by a keyboard', () => {
  afterEach(() => {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
    vi.restoreAllMocks()
  })

  it('is held only while a keyboard covers part of the page', () => {
    const seen = visualViewport(window.innerHeight)
    const { unmount } = renderHook(() => useVisibleHeight(shell))
    expect(held()).toBe('')

    seen.becomes({ height: window.innerHeight - 300 })
    expect(held()).toBe(`${window.innerHeight - 300}px`)

    seen.becomes({ height: window.innerHeight })
    expect(held()).toBe('')

    seen.becomes({ height: window.innerHeight - 300 })
    unmount()
    expect(held()).toBe('')
  })

  it('is not taken from a toolbar coming or going, nor from zooming in', () => {
    const seen = visualViewport(window.innerHeight)
    renderHook(() => useVisibleHeight(shell))

    seen.becomes({ height: window.innerHeight - 60 })
    expect(held()).toBe('')

    seen.becomes({ height: window.innerHeight / 2, scale: 2 })
    expect(held()).toBe('')
  })

  it('puts the page back when the browser has slid it up under the keyboard', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    box.focus()
    const seen = visualViewport(window.innerHeight)
    renderHook(() => useVisibleHeight(shell))

    seen.becomes({ height: window.innerHeight - 300 })
    expect(scrollTo).not.toHaveBeenCalled()

    seen.becomes({ offsetTop: 180 }, 'scroll')
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
  })

  it('moves the app down to the part that is seen, where the page stays slid (an iPhone)', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const top = () => document.documentElement.style.getPropertyValue(VISIBLE_TOP)
    const seen = visualViewport(window.innerHeight)
    const { unmount } = renderHook(() => useVisibleHeight(shell))

    seen.becomes({ height: window.innerHeight - 300, offsetTop: 180 }, 'scroll')
    expect(top()).toBe('180px')
    // The user scrolls it back by hand, or the keyboard goes.
    seen.becomes({ offsetTop: 0 }, 'scroll')
    expect(top()).toBe('')
    seen.becomes({ offsetTop: 120 }, 'scroll')
    seen.becomes({ height: window.innerHeight, offsetTop: 0 })
    expect(top()).toBe('')
    seen.becomes({ height: window.innerHeight - 300, offsetTop: 90 }, 'scroll')
    unmount()
    expect(top()).toBe('')
  })

  it('leaves the page where the browser put it while a field outside the app’s own element — a dialog’s — is being typed in', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('role', 'dialog')
    const field = dialog.appendChild(document.createElement('input'))
    field.focus()
    try {
      const seen = visualViewport(window.innerHeight)
      renderHook(() => useVisibleHeight(shell))
      seen.becomes({ height: window.innerHeight - 300, offsetTop: 180 }, 'scroll')
      expect(held()).toBe(`${window.innerHeight - 300}px`)
      expect(scrollTo).not.toHaveBeenCalled()
    } finally {
      dialog.remove()
    }
  })
})
