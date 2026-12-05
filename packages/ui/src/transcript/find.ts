import { displayMessage } from '@batonstand/protocol'
import { agentNodes, lastCleared, type TranscriptNode } from './grouping.ts'
import type { TranscriptItem } from './model.ts'
import { plainMarkdown } from './plain-markdown.ts'
import { toolView } from './tools.tsx'

/**
 * Find in chat. Most of a chat is folded away and not in the page, so the search is of what
 * the items say; a match then opens what hides it and is marked where it's drawn.
 */

/** A piece of the transcript that can hold matches: the element with this `data-find`. */
export interface FindTarget {
  id: string
  text: string
  /** The folds and cards to open to draw it, outermost first. */
  path: string[]
}

export interface FindMatch {
  target: FindTarget
  /** Which of the target's matches it is, from 0. */
  nth: number
}

function itemTargets(item: TranscriptItem, path: string[]): FindTarget[] {
  switch (item.kind) {
    case 'user':
      return [{ id: item.key, text: displayMessage(item.text), path }]
    case 'text':
      return [{ id: item.key, text: plainMarkdown(item.text), path }]
    case 'error':
      return [{ id: item.key, text: item.text, path }]
    case 'thinking': {
      const preview = item.text.trim().split('\n')[0] ?? ''
      return [
        { id: `${item.key}:head`, text: `Thinking\n${preview}`, path },
        { id: `${item.key}:body`, text: plainMarkdown(item.text), path: [...path, item.key] },
      ]
    }
    case 'tool': {
      const { call } = item
      const view = toolView(call)
      const head = {
        id: `${call.id}:head`,
        text: [view.label, view.detailText].filter(Boolean).join('\n'),
        path,
      }
      const inside = [...path, call.id]
      const run = call.agent
      if (run) {
        const prompt = typeof call.input.prompt === 'string' ? call.input.prompt : ''
        return [
          head,
          { id: `${call.id}:prompt`, text: prompt, path: inside },
          ...nodeTargets(agentNodes(run), inside),
          { id: `${call.id}:report`, text: plainMarkdown(run.report ?? ''), path: inside },
          ...(run.status === 'failed'
            ? [{ id: `${call.id}:error`, text: call.result?.text ?? '', path }]
            : []),
        ]
      }
      const failed = call.result?.isError && !view.ownsError
      return [
        head,
        ...(view.body && view.text
          ? [{ id: `${call.id}:body`, text: view.text(), path: inside }]
          : []),
        ...(failed ? [{ id: `${call.id}:error`, text: call.result?.text ?? '', path }] : []),
      ]
    }
    default:
      return []
  }
}

function nodeTargets(nodes: readonly TranscriptNode[], path: string[]): FindTarget[] {
  return nodes.flatMap((node) => {
    if (node.kind === 'item') return itemTargets(node.item, path)
    const inside = [...path, node.key]
    return node.kind === 'summary'
      ? nodeTargets(node.nodes, inside)
      : node.items.flatMap((item) => itemTargets(item, inside))
  })
}

/** What can be searched, including what a `/clear` has put away. */
export function findTargets(nodes: readonly TranscriptNode[]): FindTarget[] {
  const cleared = lastCleared(nodes)
  const key = nodes[cleared]?.key
  if (key === undefined) return nodeTargets(nodes, [])
  return [...nodeTargets(nodes.slice(0, cleared), [key]), ...nodeTargets(nodes.slice(cleared), [])]
}

/** Where `query` starts in `text`, ignoring case; matches don't overlap. */
export function occurrences(text: string, query: string): number[] {
  if (!query) return []
  // Lowered a character at a time where lowering all of it would move what follows.
  const fold = (value: string) => {
    const lower = value.toLowerCase()
    return lower.length === value.length
      ? lower
      : Array.from(value, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join(
          '',
        )
  }
  const haystack = fold(text)
  const needle = fold(query)
  const found: number[] = []
  for (
    let at = haystack.indexOf(needle);
    at >= 0;
    at = haystack.indexOf(needle, at + needle.length)
  )
    found.push(at)
  return found
}

/** Every match, in the order the transcript reads. */
export function findMatches(targets: readonly FindTarget[], query: string): FindMatch[] {
  return targets.flatMap((target) =>
    occurrences(target.text, query).map((_, nth) => ({ target, nth })),
  )
}
