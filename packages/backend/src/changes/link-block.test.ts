import { describe, expect, it } from 'vitest'
import { applyBlock, type LinkedPull, removeBlock, renderBlock } from './link-block.ts'

const shop: LinkedPull = {
  repo: 'shop',
  number: 12,
  url: 'https://github.com/a/shop/pull/12',
  state: 'open',
}
const api: LinkedPull = {
  repo: 'api',
  number: 7,
  url: 'https://github.com/a/api/pull/7',
  state: 'merged',
}

describe('the change block in a pull request description', () => {
  it('lists the pull requests, marks its own and gives the order', () => {
    const block = renderBlock('c1', 'Add billing', [api, shop], shop, ['api', 'shop'])
    expect(block).toContain('Part of the change “Add billing”')
    expect(block).toContain('api [#7](https://github.com/a/api/pull/7) (merged)')
    expect(block).toContain('shop [#12](https://github.com/a/shop/pull/12) (open) ← this one')
    expect(block).toContain('api → shop')
  })

  it('is added once, replaced in place and never touches the rest of the text', () => {
    const first = renderBlock('c1', 'T', [api, shop], shop, [])
    const added = applyBlock('My own text.\n', 'c1', first)
    expect(added.startsWith('My own text.')).toBe(true)
    const second = renderBlock('c1', 'T', [{ ...api, state: 'open' }, shop], shop, [])
    const replaced = applyBlock(`${added}\nAfter it.`, 'c1', second)
    expect(replaced).toContain('api [#7](https://github.com/a/api/pull/7) (open)')
    expect(replaced).not.toContain('(merged)')
    expect(replaced.match(/batonstand-change:c1/g)).toHaveLength(1)
    expect(replaced).toContain('After it.')
    expect(applyBlock(replaced, 'c1', second)).toBe(replaced)
  })

  it('leaves another change’s block alone, and can be taken out', () => {
    const other = renderBlock('c2', 'Other', [api, shop], shop, [])
    const mine = renderBlock('c1', 'T', [api, shop], shop, [])
    const body = applyBlock(applyBlock('Text', 'c2', other), 'c1', mine)
    expect(removeBlock(body, 'c1')).toContain('batonstand-change:c2')
    expect(removeBlock(body, 'c1')).not.toContain('batonstand-change:c1')
    expect(removeBlock('Text', 'c1')).toBe('Text')
  })
})
