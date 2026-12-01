import { describe, expect, it } from 'vitest'
import { type Doc, markdown } from './markdown.ts'
import { slug } from './ticket.ts'

const text = (words: string, ...marks: string[]): Doc => ({
  type: 'text',
  text: words,
  marks: marks.map((type) => ({ type })),
})
const node = (type: string, content: Doc[] = [], attrs?: Record<string, unknown>): Doc => ({
  type,
  content,
  attrs,
})
const paragraph = (...content: Doc[]) => node('paragraph', content)
const doc = (...content: Doc[]) => node('doc', content)

describe('a Jira document as Markdown', () => {
  it('keeps text and how it’s marked', () => {
    const link: Doc = {
      type: 'text',
      text: 'here',
      marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
    }
    expect(
      markdown(
        doc(
          node('heading', [text('Why')], { level: 1 }),
          paragraph(
            text('bold', 'strong'),
            text(' and '),
            text('code', 'code'),
            text(' '),
            link,
            node('hardBreak'),
            node('mention', [], { text: '@Sam' }),
            text(' '),
            node('status', [], { text: 'BLOCKED' }),
            text(' '),
            node('date', [], { timestamp: '1798761600000' }),
            text(' '),
            node('inlineCard', [], { url: 'https://example.com/card' }),
          ),
        ),
      ),
    ).toBe(
      '### Why\n\n**bold** and `code` [here](https://example.com)\n@Sam [BLOCKED] 2027-01-01 https://example.com/card',
    )
  })

  it('keeps lists inside lists, and tasks', () => {
    const item = (...content: Doc[]) => node('listItem', content)
    expect(
      markdown(
        doc(
          node('bulletList', [
            item(paragraph(text('one')), node('orderedList', [item(paragraph(text('inner')))])),
            item(paragraph(text('two'))),
          ]),
          node('taskList', [
            node('taskItem', [text('done')], { state: 'DONE' }),
            node('taskList', [node('taskItem', [text('later')], { state: 'TODO' })]),
          ]),
        ),
      ),
    ).toBe('- one\n  1. inner\n- two\n\n- [x] done\n  - [ ] later')
  })

  it('keeps code in its block, whatever it holds', () => {
    const code = 'a\n```\nnot the end'
    expect(markdown(doc(node('codeBlock', [text(code)], { language: 'ts' })))).toBe(
      `\`\`\`\`ts\n${code}\n\`\`\`\``,
    )
  })

  it('keeps quotes, tables and what it doesn’t know', () => {
    const cell = (words: string) => node('tableCell', [paragraph(text(words))])
    expect(
      markdown(
        doc(
          node('panel', [paragraph(text('note')), paragraph(text('more'))]),
          node('table', [
            node('tableRow', [cell('a|b'), cell('c')]),
            node('tableRow', [cell('d')]),
          ]),
          node('rule'),
          node('mediaSingle', [node('media', [], { alt: 'shot.png' })]),
          node('somethingNew', [text('still read')]),
        ),
      ),
    ).toBe(
      '> note\n>\n> more\n\n| a\\|b | c |\n| --- | --- |\n| d |\n\n---\n\n_(an attachment, shot.png, in Jira)_\n\nstill read',
    )
  })

  it('is empty for nothing', () => {
    expect([markdown(null), markdown(undefined), markdown(doc()), markdown(' x ')]).toEqual([
      '',
      '',
      '',
      'x',
    ])
  })
})

describe('a branch’s end', () => {
  it('is the summary in plain letters', () => {
    expect(slug('Fix the “sign-in” form: café!')).toBe('fix-the-sign-in-form-cafe')
    expect(slug(`${'x'.repeat(39)} and more`)).toBe('x'.repeat(39))
    expect(slug('✨')).toBe('')
  })
})
