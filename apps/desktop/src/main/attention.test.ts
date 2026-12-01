import { beforeEach, describe, expect, it } from 'vitest'
import { type AttentionHost, createAttentionCenter, type Notice } from './attention.ts'
import { soundFile } from './sounds.ts'

/** A notification fires only when the window isn't focused on that chat. */
let window: { id: number; focused: boolean } | undefined
let announced: string[]
let click: (() => void) | undefined
let logged: string[]
let center: ReturnType<typeof createAttentionCenter>

beforeEach(() => {
  window = { id: 1, focused: true }
  announced = []
  click = undefined
  logged = []
  const host: AttentionHost = {
    window: () => window,
    show: ({ title }, onClick) => {
      announced.push(`notification ${title}`)
      click = onClick
    },
    play: (sound) => announced.push(`sound ${sound}`),
    setBadge: (count) => announced.push(`badge ${count}`),
    reveal: () => {
      announced.push('reveal')
      window ??= { id: 2, focused: false }
    },
    open: (windowId, workspaceId, sessionId) =>
      announced.push(`open ${workspaceId}/${sessionId} in ${windowId}`),
    log: (line) => logged.push(line),
  }
  center = createAttentionCenter(host)
})

const notice = (sessionId: string, values: Partial<Notice> = {}): Notice => ({
  workspaceId: 'ws',
  sessionId,
  title: sessionId,
  body: 'Claude has finished.',
  notification: true,
  sound: 'chime',
  ...values,
})

describe('the attention center', () => {
  it('says nothing about the chat the focused window shows', () => {
    center.setViewing(1, 'oak')
    center.notify(notice('oak'))
    expect(announced).toEqual([])
    // Another chat is news, in the same workspace too.
    center.notify(notice('elm'))
    expect(announced).toEqual(['notification elm', 'sound chime'])
  })

  it.each([
    ['the window isn’t focused', () => (window = { id: 1, focused: false })],
    ['the window shows something else', () => center.setViewing(1, null)],
    ['the window is closed', () => (window = undefined)],
    ['another window showed it', () => (window = { id: 2, focused: true })],
  ])('announces the chat when %s', (_why, change) => {
    center.setViewing(1, 'oak')
    change()
    center.notify(notice('oak'))
    expect(announced).toEqual(['notification oak', 'sound chime'])
  })

  it('logs what it decided and why, by id alone', () => {
    center.setViewing(1, 'oak-0000-1111')
    center.notify(notice('oak-0000-1111', { title: 'secret' }))
    center.notify(notice('elm-0000-2222'))
    window = { id: 1, focused: false }
    center.setViewing(1, null)
    center.notify(notice('oak-0000-1111'))
    window = undefined
    center.notify(notice('oak-0000-1111'))
    expect(logged).toEqual([
      'chat oak-0000: on screen, silent (window focused, showing chat oak-0000)',
      'chat elm-0000: announced (window focused, showing chat oak-0000)',
      'chat oak-0000: announced (window not focused, showing no chat)',
      'chat oak-0000: announced (no window)',
    ])
  })

  it('does as the settings say', () => {
    center.notify(notice('a', { notification: false }))
    center.notify(notice('b', { sound: 'none' }))
    center.notify(notice('c', { notification: false, sound: 'none' }))
    center.preview('knock')
    center.preview('none')
    expect(announced).toEqual(['sound chime', 'notification b', 'sound knock'])
  })

  it('opens the chat of a clicked notification, in a new window once it listens', () => {
    center.windowReady(1)
    center.notify(notice('oak'))
    click?.()
    expect(announced.slice(2)).toEqual(['reveal', 'open ws/oak in 1'])

    announced = []
    window = undefined
    center.notify(notice('elm'))
    click?.()
    expect(announced.slice(2)).toEqual(['reveal'])
    center.windowReady(2)
    center.windowReady(2)
    expect(announced.slice(3)).toEqual(['open ws/elm in 2'])
  })
})

describe('the sounds', () => {
  it.each(['chime', 'knock', 'rise'] as const)('%s is a short, audible WAV', (name) => {
    const file = soundFile(name)
    expect(file.toString('ascii', 0, 4)).toBe('RIFF')
    expect(file.readUInt32LE(4)).toBe(file.length - 8)
    expect(file.readUInt32LE(40)).toBe(file.length - 44)
    const seconds = (file.length - 44) / 2 / file.readUInt32LE(24)
    expect(seconds).toBeGreaterThan(0.1)
    expect(seconds).toBeLessThan(1.5)
    let peak = 0
    for (let at = 44; at < file.length; at += 2) {
      peak = Math.max(peak, Math.abs(file.readInt16LE(at)))
    }
    expect(peak).toBeGreaterThan(5000)
    expect(peak).toBeLessThan(32_767)
  })
})
