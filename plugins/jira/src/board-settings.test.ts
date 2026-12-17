import { describe, expect, it } from 'vitest'
import { suggestFields } from './board-settings.ts'

const all = [
  { id: 'customfield_1', name: 'Story Points', custom: true },
  { id: 'customfield_2', name: 'Epic Link', custom: true },
  { id: 'priority', name: 'Priority' },
  { id: 'customfield_3', name: 'Sprint Points', custom: true },
]

describe('suggestFields', () => {
  it('puts names that start with the text before those with a word that does', () => {
    expect(suggestFields(all, 'poi').map((one) => one.value)).toEqual([
      'Sprint Points',
      'Story Points',
    ])
    expect(suggestFields(all, 'pri').map((one) => one.value)).toEqual(['Priority', 'Sprint Points'])
  })

  it('shows a custom field’s id and finds no more than fits', () => {
    expect(suggestFields(all, 'epi')).toEqual([
      { value: 'Epic Link', label: 'Epic Link (customfield_2)' },
    ])
    expect(suggestFields(all, 'zzz')).toEqual([])
  })
})
