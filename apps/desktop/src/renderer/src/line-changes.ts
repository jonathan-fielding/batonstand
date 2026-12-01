import { unwrap, type Workspace } from '@batonstand/protocol'
import { useQuery } from '@tanstack/react-query'

/** Each count runs git over a checkout, so only a few at a time. */
const AT_ONCE = 3
let running = 0
const waiting: (() => void)[] = []

async function queued<T>(run: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
  else running++
  try {
    return await run()
  } finally {
    const next = waiting.shift()
    // The next one takes this one's place.
    if (next) next()
    else running--
  }
}

/**
 * The lines a workspace has added and removed against its target branch, as its Changes list
 * counts them. Asked again when shown, and after a turn.
 */
export function useLineChanges(workspace: Workspace, wanted: boolean) {
  return useQuery({
    queryKey: ['line-changes', workspace.id, workspace.lastActivityAt],
    enabled: wanted && workspace.state === 'ready',
    queryFn: () =>
      queued(async () => {
        const list = unwrap(
          await window.api.invoke('diff.list', { workspaceId: workspace.id, scope: 'all' }),
        )
        return { added: list.linesAdded, removed: list.linesRemoved }
      }),
    // A folder that can't be compared just shows no counts.
    retry: false,
    staleTime: 10_000,
  }).data
}
