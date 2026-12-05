import { occurrences } from './find.ts'

/** Marking matches where they're drawn, with the CSS Custom Highlight API: the page isn't changed. */

const ALL = 'baton-find'
const CURRENT = 'baton-find-current'
/** More marks than this slow drawing and say nothing more. */
const MOST = 2000

const elements = (container: Element, id: string) => [
  ...container.querySelectorAll(`[data-find="${CSS.escape(id)}"]`),
]

/** The ranges of `query` in a target's elements, across the spans its text is split into. */
export function matchRanges(parts: readonly Element[], query: string): Range[] {
  const nodes: { node: Text; start: number }[] = []
  let text = ''
  for (const part of parts) {
    // Between two parts, so that no match runs from one into the other.
    if (text) text += '\n'
    const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      nodes.push({ node: node as Text, start: text.length })
      text += node.textContent ?? ''
    }
  }
  const place = (at: number) => {
    let low = 0
    let high = nodes.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if ((nodes[middle]?.start ?? 0) <= at) low = middle
      else high = middle - 1
    }
    return nodes[low]
  }
  return occurrences(text, query).flatMap((at) => {
    const from = place(at)
    const to = place(at + query.length - 1)
    if (!from || !to) return []
    const range = document.createRange()
    range.setStart(from.node, at - from.start)
    range.setEnd(to.node, at + query.length - to.start)
    return [range]
  })
}

/** Scrolls whatever holds `element`, up to and including `container`, so that `box` is middling. */
function scrollTo(container: Element, element: Element, box: () => DOMRect) {
  for (let at: Element | null = element; at; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && getComputedStyle(at).overflowY !== 'visible') {
      const frame = at.getBoundingClientRect()
      const now = box()
      if (now.top < frame.top || now.bottom > frame.bottom) {
        at.scrollTop += now.top - frame.top - (at.clientHeight - now.height) / 2
      }
    }
    if (at === container) return
  }
}

export interface Mark {
  /** The targets holding matches. */
  targets: readonly string[]
  query: string
  current?: { id: string; nth: number }
}

/** Marks the matches drawn in `container`, and with `scroll` brings the current one into view. */
export function markMatches(container: Element, mark: Mark, scroll: boolean): void {
  clearMarks(container)
  const all: Range[] = []
  for (const id of mark.targets) {
    if (id === mark.current?.id || all.length >= MOST) continue
    all.push(...matchRanges(elements(container, id), mark.query))
  }
  if (mark.current) {
    const parts = elements(container, mark.current.id)
    const ranges = matchRanges(parts, mark.query)
    // Where fewer are drawn than were counted (cut short, say), the nearest to it.
    const range = ranges[Math.min(mark.current.nth, ranges.length - 1)]
    all.push(...ranges.filter((other) => other !== range))
    const holder = range?.startContainer.parentElement ?? parts[0]
    parts[0]?.setAttribute('data-find-current', '')
    if (range) CSS.highlights.set(CURRENT, new Highlight(range))
    if (scroll && holder) {
      // A row off screen hasn't been laid out: bring it near first, then place the match.
      holder.scrollIntoView({ block: 'nearest' })
      scrollTo(container, holder, () => (range ?? holder).getBoundingClientRect())
    }
  }
  CSS.highlights.set(ALL, new Highlight(...all.slice(0, MOST)))
}

export function clearMarks(container: Element): void {
  CSS.highlights.delete(ALL)
  CSS.highlights.delete(CURRENT)
  for (const element of container.querySelectorAll('[data-find-current]')) {
    element.removeAttribute('data-find-current')
  }
}
