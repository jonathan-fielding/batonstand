/**
 * Jira's document format (ADF) as Markdown, for an agent to read. Anything unknown gives its
 * text.
 */

export interface Doc {
  type?: string
  version?: number
  text?: string
  attrs?: Record<string, unknown>
  marks?: { type: string; attrs?: Record<string, unknown> }[]
  content?: Doc[]
}

const attribute = (node: Doc, name: string) => {
  const value = node.attrs?.[name]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

/** The longest run of backticks in a text. */
const backticks = (text: string) =>
  Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))

function marked(node: Doc): string {
  let text = node.text ?? ''
  const marks = new Map(node.marks?.map((mark) => [mark.type, mark.attrs]))
  if (marks.has('code')) {
    const fence = '`'.repeat(backticks(text) + 1)
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
    text = `${fence}${pad}${text}${pad}${fence}`
  }
  if (marks.has('strong')) text = `**${text}**`
  if (marks.has('em')) text = `_${text}_`
  if (marks.has('strike')) text = `~~${text}~~`
  const href = marks.get('link')?.href
  return typeof href === 'string' ? `[${text}](${href})` : text
}

function inline(node: Doc): string {
  switch (node.type) {
    case 'text':
      return marked(node)
    case 'hardBreak':
      return '\n'
    case 'mention':
      return attribute(node, 'text') || '@someone'
    case 'emoji':
      return attribute(node, 'text') || attribute(node, 'shortName')
    case 'status':
      return `[${attribute(node, 'text')}]`
    case 'date': {
      const when = new Date(Number(attribute(node, 'timestamp')))
      return Number.isNaN(when.getTime()) ? '' : when.toISOString().slice(0, 10)
    }
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return attribute(node, 'url')
    case 'media':
    case 'mediaInline': {
      const name = attribute(node, 'alt')
      return `_(an attachment${name ? `, ${name},` : ''} in Jira)_`
    }
    default:
      return node.text ?? (node.content ?? []).map(inline).join('')
  }
}

const indented = (text: string, first: string) =>
  text
    .split('\n')
    .map((line, i) => (i === 0 ? first + line : line && ' '.repeat(first.length) + line))
    .join('\n')

const quoted = (text: string) =>
  text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')

function table(rows: Doc[]): string {
  const lines = rows.map((row) => {
    const cells = (row.content ?? []).map((cell) =>
      blocks(cell.content).replace(/\n+/g, ' ').replaceAll('|', '\\|'),
    )
    return `| ${cells.join(' | ')} |`
  })
  const columns = rows[0]?.content?.length ?? 0
  lines.splice(1, 0, `|${' --- |'.repeat(columns)}`)
  return lines.join('\n')
}

function block(node: Doc): string {
  const content = node.content ?? []
  switch (node.type) {
    case 'paragraph':
    case 'taskItem':
    case 'decisionItem':
      return content.map(inline).join('')
    case 'heading': {
      // Under the file's own headings.
      const level = Math.min(6, (Number(attribute(node, 'level')) || 1) + 2)
      return `${'#'.repeat(level)} ${content.map(inline).join('')}`
    }
    case 'bulletList':
    case 'orderedList': {
      const from = Number(attribute(node, 'order')) || 1
      return content
        .map((item, i) => {
          const marker = node.type === 'orderedList' ? `${from + i}. ` : '- '
          return indented(blocks(item.content, '\n'), marker)
        })
        .join('\n')
    }
    case 'taskList':
    case 'decisionList':
      return content
        .map((item) => {
          // A list inside a list sits among its items.
          if (item.type === node.type) return indented(block(item), '  ')
          const box =
            item.type === 'taskItem' ? `[${attribute(item, 'state') === 'DONE' ? 'x' : ' '}] ` : ''
          return indented(block(item), `- ${box}`)
        })
        .join('\n')
    case 'codeBlock': {
      const code = content.map((child) => child.text ?? '').join('')
      // Longer than any run inside, so the code can't end its own block.
      const fence = '`'.repeat(Math.max(3, backticks(code) + 1))
      const language = attribute(node, 'language').replace(/[^\w+#.-]/g, '')
      return `${fence}${language}\n${code}\n${fence}`
    }
    case 'blockquote':
    case 'panel':
      return quoted(blocks(content))
    case 'rule':
      return '---'
    case 'table':
      return table(content)
    case 'expand':
    case 'nestedExpand': {
      const title = attribute(node, 'title')
      return [title && `**${title}**`, blocks(content)].filter(Boolean).join('\n\n')
    }
    case 'doc':
    case 'mediaSingle':
    case 'mediaGroup':
    case 'layoutSection':
    case 'layoutColumn':
      return blocks(content)
    default:
      return inline(node)
  }
}

function blocks(nodes: Doc[] = [], between = '\n\n'): string {
  return nodes.map(block).filter(Boolean).join(between)
}

/** A document, or plain text, as Markdown; empty for nothing. */
export function markdown(doc: unknown): string {
  if (typeof doc === 'string') return doc.trim()
  return doc && typeof doc === 'object' ? block(doc as Doc).trim() : ''
}
