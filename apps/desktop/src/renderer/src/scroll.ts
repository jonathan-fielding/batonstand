/**
 * Scroll `scroller` so `target` sits in its middle, and nothing else. `scrollIntoView` also
 * scrolls every ancestor, `overflow: hidden` ones too, and the page root has no scrollbar to
 * bring it back: the whole app slid out of view.
 */
export function centreIn(scroller: HTMLElement, target: Element) {
  const box = scroller.getBoundingClientRect()
  const at = target.getBoundingClientRect()
  const top = scroller.scrollTop + (at.top - box.top) - (box.height - at.height) / 2
  scroller.scrollTo({ top: Math.max(0, top) })
}

/** Snap back anything that scrolled which has no scrollbar to undo it (the page itself). */
export function keepPageStill() {
  const reset = () => {
    for (const element of [
      document.documentElement,
      document.body,
      document.getElementById('root'),
    ]) {
      if (element && (element.scrollTop || element.scrollLeft)) element.scrollTo(0, 0)
    }
  }
  document.addEventListener('scroll', reset, { capture: true, passive: true })
}
