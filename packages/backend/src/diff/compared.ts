import { ProtocolError } from '@batonstand/protocol'
import { type Checkout, requireCheckout } from '../workspaces/checkouts.ts'

/**
 * A file of a diff: the checkout it's in, its path there, and what that checkout's part of the
 * diff compares. A diff's `base` and `tree` name one object for each checkout, in order.
 */
export function comparedAt<T extends Pick<Checkout, 'folder'>>(
  checkouts: readonly T[],
  { base, tree }: { base: string; tree: string },
  file: string,
) {
  const { checkout, index, path } = requireCheckout(checkouts, file)
  const bases = base.split(',')
  const trees = tree.split(',')
  const mismatch = () =>
    new ProtocolError('invalid_input', 'That comparison isn’t of this workspace.')
  if (bases.length !== checkouts.length || trees.length !== checkouts.length) throw mismatch()
  return {
    checkout,
    path,
    base: bases[index] as string,
    tree: trees[index] as string,
    /** Another path of the same checkout, such as a renamed file's old one. */
    pathOf(other: string) {
      const found = requireCheckout(checkouts, other)
      if (found.index !== index) throw mismatch()
      return found.path
    },
  }
}
