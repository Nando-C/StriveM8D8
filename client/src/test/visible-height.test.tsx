import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useVisibleHeight, VISIBLE_HEIGHT } from '@/hooks/useVisibleHeight'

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
const held = () => document.documentElement.style.getPropertyValue(VISIBLE_HEIGHT)

describe('the height left by a keyboard', () => {
  afterEach(() => {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
    vi.restoreAllMocks()
  })

  it('is held only while a keyboard covers part of the page', () => {
    const seen = visualViewport(window.innerHeight)
    const { unmount } = renderHook(() => useVisibleHeight())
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
    renderHook(() => useVisibleHeight())

    seen.becomes({ height: window.innerHeight - 60 })
    expect(held()).toBe('')

    seen.becomes({ height: window.innerHeight / 2, scale: 2 })
    expect(held()).toBe('')
  })

  it('puts the page back when the browser has slid it up under the keyboard', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const seen = visualViewport(window.innerHeight)
    renderHook(() => useVisibleHeight())

    seen.becomes({ height: window.innerHeight - 300 })
    expect(scrollTo).not.toHaveBeenCalled()

    seen.becomes({ offsetTop: 180 }, 'scroll')
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
  })
})
