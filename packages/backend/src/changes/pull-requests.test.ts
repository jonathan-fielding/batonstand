import { describe, expect, it } from 'vitest'
import { createPullRequestPrompt } from '../github/prompts.ts'
import { changePullRequestNote } from './pull-requests.ts'

const info = {
  title: 'Add team billing',
  goal: 'Subscribe and see invoices',
  refs: [{ key: 'PAY-142', url: 'https://example.invalid/PAY-142' }],
  others: ['api'],
  releaseAfter: null,
  breaking: null,
}

describe('the pull request note for a change', () => {
  it('names the change, its goal and its tickets, and says order does not matter', () => {
    const note = changePullRequestNote(info)
    expect(note).toContain('“Add team billing”')
    expect(note).toContain('also has parts in api')
    expect(note).toContain('Subscribe and see invoices')
    expect(note).toContain('PAY-142')
    expect(note).toContain('whichever order')
  })

  it('says what to merge first, and warns of a part that cannot work alone', () => {
    const note = changePullRequestNote({
      ...info,
      releaseAfter: 'api',
      breaking: { reason: 'needs the new endpoint' },
    })
    expect(note).toContain('pull request in api is best merged first')
    expect(note).toContain('can’t work alone: needs the new endpoint')
    expect(note).toContain('maintenance window')
    expect(note).not.toContain('whichever order')
  })

  it('is in the Create pull request prompt, and absent for a change of one', () => {
    const base = { branch: 'oak', targetBranch: 'main' }
    expect(createPullRequestPrompt({ ...base, change: changePullRequestNote(info) })).toContain(
      'one part of a larger change',
    )
    expect(createPullRequestPrompt(base)).not.toContain('larger change')
  })
})
