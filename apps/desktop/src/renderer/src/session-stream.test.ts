import { beforeEach, describe, expect, it } from 'vitest'
import { KEPT_FEEDS, useSessionFeeds } from './session-stream.ts'

const { view, evict, update } = useSessionFeeds.getState()
const held = () => Object.keys(useSessionFeeds.getState().feeds)
const chats = Array.from({ length: KEPT_FEEDS }, (_, i) => `chat-${i}`)

describe('session feeds', () => {
  beforeEach(() => {
    useSessionFeeds.setState({ feeds: {} })
    for (const chat of chats) view(chat)
  })

  it('drops the chat viewed longest ago', () => {
    view('another')
    expect(held()).toEqual([...chats.slice(1), 'another'])
  })

  it('keeps a chat viewed again, with what it holds', () => {
    update('chat-0', () => ({ status: 'running' }))
    view('chat-0')
    view('another')
    expect(held()).toEqual([...chats.slice(2), 'chat-0', 'another'])
    expect(useSessionFeeds.getState().feeds['chat-0']?.status).toBe('running')
  })

  it('drops a chat when told to', () => {
    evict('chat-2')
    expect(held()).toEqual(chats.filter((chat) => chat !== 'chat-2'))
  })
})
