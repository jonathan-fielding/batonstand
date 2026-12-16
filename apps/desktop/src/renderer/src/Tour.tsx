import { useEffect, useState } from 'react'
import { TOUR_STOPS, useTour } from './tour-stops.ts'
import { BUTTON, PRIMARY } from './ui.tsx'

const CARD_WIDTH = 320
const CARD_HEIGHT = 190
const MARGIN = 12

interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** Where the target is now; undefined when it isn't on screen. */
function boxOf(selector: string | undefined): Box | undefined {
  if (!selector) return undefined
  const rect = document.querySelector(selector)?.getBoundingClientRect()
  if (!rect || rect.width === 0 || rect.height === 0) return undefined
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

/** The card's corner: beside the target, or above it when it spans the window. */
function cardPosition(box: Box | undefined): { left: number; top: number } {
  const { innerWidth, innerHeight } = window
  const clamp = (value: number, max: number) => Math.max(MARGIN, Math.min(value, max))
  if (!box) {
    return {
      left: (innerWidth - CARD_WIDTH) / 2,
      top: (innerHeight - CARD_HEIGHT) / 2,
    }
  }
  if (box.width > innerWidth * 0.4) {
    return {
      left: clamp(box.left + box.width / 2 - CARD_WIDTH / 2, innerWidth - CARD_WIDTH - MARGIN),
      top: clamp(box.top - CARD_HEIGHT - MARGIN, innerHeight - CARD_HEIGHT - MARGIN),
    }
  }
  const right = box.left + box.width + MARGIN
  const left = right + CARD_WIDTH + MARGIN <= innerWidth ? right : box.left - CARD_WIDTH - MARGIN
  return {
    left: clamp(left, innerWidth - CARD_WIDTH - MARGIN),
    top: clamp(box.top, innerHeight - CARD_HEIGHT - MARGIN),
  }
}

/** A short tour of the main screen: each stop picks one part out and says what it's for. */
export function Tour() {
  const { step, go, stop } = useTour()
  const [box, setBox] = useState<Box>()
  const stopAt = step === undefined ? undefined : TOUR_STOPS[step]
  const target = stopAt?.target

  // The layout may still be settling (a workspace has just opened), so look again for a while.
  useEffect(() => {
    if (!stopAt) return
    const update = () => setBox(boxOf(target))
    update()
    const timer = setInterval(update, 250)
    window.addEventListener('resize', update)
    return () => {
      clearInterval(timer)
      window.removeEventListener('resize', update)
    }
  }, [stopAt, target])

  useEffect(() => {
    if (step === undefined) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stop()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step, stop])

  if (step === undefined || !stopAt) return null
  const position = cardPosition(box)
  const last = step === TOUR_STOPS.length - 1
  return (
    <div data-testid="tour" className="fixed inset-0 z-[60]">
      {box ? (
        <div
          aria-hidden
          className="pointer-events-none fixed rounded-lg ring-2 ring-accent"
          style={{
            left: box.left - 4,
            top: box.top - 4,
            width: box.width + 8,
            height: box.height + 8,
            boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.35)',
          }}
        />
      ) : (
        <div aria-hidden className="pointer-events-none fixed inset-0 bg-black/35" />
      )}
      <section
        aria-label="Tour"
        className="fixed flex flex-col gap-2 rounded-xl border border-border bg-bg p-4 text-sm text-fg shadow-2xl"
        style={{ left: position.left, top: position.top, width: CARD_WIDTH }}
      >
        <p className="text-xs text-fg-muted">
          {step + 1} of {TOUR_STOPS.length}
        </p>
        <h2 className="text-base font-medium">{stopAt.title}</h2>
        <p className="text-fg-muted">{stopAt.text}</p>
        <div className="mt-1 flex items-center gap-2">
          <button type="button" className={BUTTON} onClick={stop}>
            {last ? 'Close' : 'Skip tour'}
          </button>
          <span className="flex-1" />
          {step > 0 && (
            <button type="button" className={BUTTON} onClick={() => go(step - 1)}>
              Back
            </button>
          )}
          <button type="button" className={PRIMARY} onClick={() => (last ? stop() : go(step + 1))}>
            {last ? 'Done' : 'Next'}
          </button>
        </div>
      </section>
    </div>
  )
}
