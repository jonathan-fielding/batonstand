import { useCallback, useRef } from 'react'

/**
 * Keeps a chat at its newest message until the reader scrolls up, and again once
 * they're back at the end.
 */

/** How close to the end counts as being there, in pixels. */
const AT_END = 8

export interface Scrolled {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export const atEnd = ({ scrollTop, scrollHeight, clientHeight }: Scrolled) =>
  scrollHeight - scrollTop - clientHeight <= AT_END

/**
 * Whether to follow after a scroll that started at `from`: only going up leaves the end. `seen`
 * is how tall the chat was when last drawn. More may have arrived below by the time a scroll is
 * heard of, so going down to where the end was drawn is reaching it too.
 */
export function followsAfterScroll(
  following: boolean,
  from: number,
  now: Scrolled,
  seen = now.scrollHeight,
): boolean {
  if (atEnd(now)) return true
  if (now.scrollTop < from) return false
  // Where the end was, not past it: what grows above the reader moves them down too.
  const cameToSeenEnd =
    now.scrollTop > from && Math.abs(seen - now.clientHeight - now.scrollTop) <= AT_END
  return following || cameToSeenEnd
}

/**
 * Follows the end of a scrolling element whose first child holds what's in it. Its own size
 * counts too: what appears beneath it, such as a question to answer, takes its room.
 */
function followNewest(element: HTMLElement) {
  let following = true
  let from = element.scrollTop
  /** Its height as last drawn: a change of size is told after the scrolls before it. */
  let seen = element.scrollHeight
  const stick = () => {
    if (following) element.scrollTop = element.scrollHeight
  }
  const observer = new ResizeObserver(() => {
    seen = element.scrollHeight
    stick()
  })
  observer.observe(element)
  if (element.firstElementChild) observer.observe(element.firstElementChild)
  const scrolled = () => {
    following = followsAfterScroll(following, from, element, seen)
    from = element.scrollTop
  }
  // What a click opens is there to be read from where it was clicked, not scrolled past.
  let settling = 0
  const clicked = () => {
    following = false
    // Nor may the browser hold the end still and let it open upwards, as its scroll anchoring
    // sometimes would.
    element.style.overflowAnchor = 'none'
    cancelAnimationFrame(settling)
    settling = requestAnimationFrame(() => {
      // Asked before anchoring is back, so that it's answered without.
      following = atEnd(element)
      element.style.overflowAnchor = ''
    })
  }
  element.addEventListener('scroll', scrolled, { passive: true })
  element.addEventListener('click', clicked, true)
  return {
    toEnd() {
      following = true
      stick()
    },
    /** Stops following, ahead of scrolling to somewhere in particular. */
    release() {
      following = false
    },
    stop() {
      observer.disconnect()
      cancelAnimationFrame(settling)
      element.removeEventListener('scroll', scrolled)
      element.removeEventListener('click', clicked, true)
    },
  }
}

/**
 * `ref` goes on the scrolling element; `toEnd` returns to the newest, as sending does, and
 * `release` leaves it, as going to a match does.
 */
export function useFollowNewest() {
  const follower = useRef<ReturnType<typeof followNewest>>(null)
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) return
    const follow = followNewest(element)
    follower.current = follow
    return follow.stop
  }, [])
  const toEnd = useCallback(() => follower.current?.toEnd(), [])
  const release = useCallback(() => follower.current?.release(), [])
  return { ref, toEnd, release }
}
