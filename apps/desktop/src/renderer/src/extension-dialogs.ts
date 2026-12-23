import type { ExtensionEvent } from '@batonstand/protocol'
import { create } from 'zustand'

export type AskedDialog = Extract<ExtensionEvent, { type: 'dialog' }>

/** The questions extensions are waiting on, the first asked first. */
export const useExtensionDialogs = create<{
  asked: AskedDialog[]
  ask: (dialog: AskedDialog) => void
  close: (id: string) => void
  clear: () => void
}>()((set) => ({
  asked: [],
  ask: (dialog) =>
    set(({ asked }) => ({ asked: [...asked.filter((one) => one.id !== dialog.id), dialog] })),
  close: (id) => set(({ asked }) => ({ asked: asked.filter((one) => one.id !== id) })),
  clear: () => set({ asked: [] }),
}))

export type AskedStart = Extract<ExtensionEvent, { type: 'startChange' }>

/** The start-a-change questions extensions are waiting on, the first asked first. */
export const useExtensionStarts = create<{
  asked: AskedStart[]
  ask: (start: AskedStart) => void
  close: (id: string) => void
  clear: () => void
}>()((set) => ({
  asked: [],
  ask: (start) =>
    set(({ asked }) => ({ asked: [...asked.filter((one) => one.id !== start.id), start] })),
  close: (id) => set(({ asked }) => ({ asked: asked.filter((one) => one.id !== id) })),
  clear: () => set({ asked: [] }),
}))
