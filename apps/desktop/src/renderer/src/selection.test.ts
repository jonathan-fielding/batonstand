import { beforeEach, describe, expect, it } from 'vitest'
import { type Page, useSelection } from './selection.ts'

/** Back (⌘[) and Forward (⌘]). */

const workspace = (id: string): Page => ({ kind: 'workspace', id })
const state = () => useSelection.getState()
const shown = () => state().selection?.id
const anything = () => true

beforeEach(() => useSelection.setState({ selection: undefined, back: [], forward: [] }))

describe('going back and forward', () => {
  it('walks the pages visited, and a new visit ends the way forward', () => {
    for (const id of ['a', 'b', 'b', 'c']) state().select(workspace(id))
    state().go(-1, anything)
    expect(shown()).toBe('b')
    state().go(-1, anything)
    expect(shown()).toBe('a')
    state().go(-1, anything)
    expect(shown()).toBe('a')
    state().go(1, anything)
    expect(shown()).toBe('b')
    state().select(workspace('d'))
    state().go(1, anything)
    expect(shown()).toBe('d')
    state().go(-1, anything)
    expect(shown()).toBe('b')
  })

  it('passes over what no longer exists, and doesn’t stay put on the way', () => {
    for (const id of ['a', 'gone', 'a', 'gone', 'b']) state().select(workspace(id))
    const exists = (page: Page) => page.id !== 'gone'
    state().go(-1, exists)
    expect(shown()).toBe('a')
    // The other visit to it is the page shown: nothing further back.
    state().go(-1, exists)
    expect(shown()).toBe('a')
    state().go(1, exists)
    expect(shown()).toBe('b')
  })
})
