import type { FileAttachment } from '@batonstand/protocol'
import type { ModelChoice } from '@batonstand/ui/composer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The store looks for local storage as it's made, so it has to be there before the import.
vi.hoisted(() => {
  const items = new Map<string, string>()
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    },
  })
})

import { useComposerRequests, useComposerState, useDraftReloads } from './composer-state.ts'

const state = () => useComposerState.getState()
const file = (path: string) => ({ path }) as FileAttachment
const choice = (model: string) => ({ model }) as ModelChoice

beforeEach(() => {
  useComposerState.setState({ drafts: {}, choices: {}, files: {}, reviews: {} })
})

describe('drafts, files and reviews', () => {
  it('forgets a draft that is blank', () => {
    state().setDraft('a', 'hello')
    state().setDraft('b', 'other')
    state().setDraft('a', '  \n')
    expect(state().drafts).toEqual({ b: 'other' })
  })

  it('adds files, and takes them off', () => {
    state().addFile('a', file('one'))
    state().addFile('a', file('two'))
    state().removeFiles('a', ['one'])
    expect(state().files).toEqual({ a: [file('two')] })
    state().removeFiles('a', ['two'])
    expect(state().files).toEqual({})
  })

  it('attaches each review thread once', () => {
    state().attachReviews('a', ['t1', 't2'])
    state().attachReviews('a', ['t2', 't3'])
    expect(state().reviews).toEqual({ a: ['t1', 't2', 't3'] })
  })

  it('takes threads off every waiting message', () => {
    state().attachReviews('a', ['t1', 't2'])
    state().attachReviews('b', ['t1'])
    state().detachReviews(['t1'])
    expect(state().reviews).toEqual({ a: ['t2'] })
  })
})

describe('model choices', () => {
  it('sets and clears a choice', () => {
    state().setChoice('a', choice('x'))
    state().setChoice('b', choice('y'))
    state().clearChoice('a')
    expect(state().choices).toEqual({ b: choice('y') })
  })

  it('moves what a workspace held to the session its message created', () => {
    state().setChoice('workspace:w', choice('chosen'))
    state().setDraft('workspace:w', 'sent')
    state().addFile('workspace:w', file('one'))
    state().attachReviews('workspace:w', ['t1'])
    state().promote('workspace:w', 's', choice('sent'))
    expect(state()).toMatchObject({
      choices: { s: choice('chosen') },
      drafts: {},
      files: { s: [file('one')] },
      reviews: { s: ['t1'] },
    })
    expect(Object.keys(state().files)).toEqual(['s'])
    expect(Object.keys(state().reviews)).toEqual(['s'])
  })

  it('keeps what the message was sent with when no choice was made', () => {
    state().promote('workspace:w', 's', choice('sent'))
    expect(state().choices).toEqual({ s: choice('sent') })
  })

  it("keeps a session's own choice and what waits for its next message", () => {
    state().setChoice('s', choice('chosen'))
    state().setDraft('s', 'next')
    state().addFile('s', file('one'))
    state().attachReviews('s', ['t1'])
    state().promote('s', 's', choice('sent'))
    expect(state()).toMatchObject({
      choices: { s: choice('chosen') },
      drafts: { s: 'next' },
      files: { s: [file('one')] },
      reviews: { s: ['t1'] },
    })
  })

  it('drops the carried-over picks of version 1', () => {
    const { migrate } = useComposerState.persist.getOptions()
    const stored = {
      drafts: { a: 'hello' },
      lastChoice: choice('last'),
      choices: { 'new-workspace': choice('dialog'), a: choice('x') },
    }
    expect(migrate?.(stored, 1)).toEqual({ drafts: { a: 'hello' }, choices: { a: choice('x') } })
    expect(migrate?.({}, 1)).toEqual({ choices: {} })
  })
})

describe('asking the composer', () => {
  it('counts the reloads of each draft', () => {
    const { reload } = useDraftReloads.getState()
    reload('a')
    reload('a')
    reload('b')
    expect(useDraftReloads.getState().versions).toEqual({ a: 2, b: 1 })
  })

  it('holds a request until it is done', () => {
    const { ask, done } = useComposerRequests.getState()
    ask('picker')
    ask('find')
    done('picker')
    expect(useComposerRequests.getState()).toMatchObject({
      focus: false,
      picker: false,
      find: true,
    })
  })
})
