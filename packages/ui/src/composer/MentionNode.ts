import {
  formatMention,
  mentionText,
  parseExtensionMention,
  TEMPLATE_MENTION,
} from '@batonstand/protocol'
import { mergeAttributes, Node } from '@tiptap/core'

const sigil = (path: string) => (parseExtensionMention(path) ? '#' : '@')

/**
 * A mention in the editor: one chip. A file's or template's is stored in the draft as
 * `@⟦label⟧(path)`; an extension's, whose `path` is its `ext:` target, as `#⟦label⟧(target)`.
 */
export const Mention = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addAttributes() {
    return {
      path: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-mention'),
        renderHTML: ({ path }) => ({
          'data-mention': path,
          ...(sigil(path) === '@' && {
            title: path.startsWith(TEMPLATE_MENTION) ? 'Artifact template' : path,
          }),
        }),
      },
      label: {
        default: '',
        parseHTML: (element) => element.textContent?.replace(/^[@#]/, ''),
        renderHTML: () => ({}),
      },
    }
  },
  parseHTML: () => [{ tag: 'span[data-mention]' }],
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { class: 'baton-mention' }),
      `${sigil(node.attrs.path)}${node.attrs.label}`,
    ]
  },
  renderText: ({ node }) => {
    const { path, label } = node.attrs
    return sigil(path) === '#' ? `#⟦${mentionText(label)}⟧(${path})` : formatMention(path, label)
  },
})
