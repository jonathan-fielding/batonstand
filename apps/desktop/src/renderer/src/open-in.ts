import { OPEN_IN_SETTING, type OpenApp, type ProtocolError, unwrap } from '@batonstand/protocol'
import { useQuery } from '@tanstack/react-query'
import { create } from 'zustand'
import { useCenterTabs } from './diffs.ts'
import { useSetSetting, useSetting } from './settings.ts'

/** Why each workspace's last try at opening in another app failed, if it did. */
export const useOpenInErrors = create<{
  errors: Record<string, string>
  set(workspaceId: string, error: string | undefined): void
}>()((set) => ({
  errors: {},
  set: (workspaceId, error) =>
    set((state) => {
      const { [workspaceId]: _, ...errors } = state.errors
      return { errors: error ? { ...errors, [workspaceId]: error } : errors }
    }),
}))

/** The file the workspace's main area is showing, if it's showing one. */
function fileOnScreen(workspaceId: string): string | undefined {
  const { tabs, views } = useCenterTabs.getState()
  return tabs[workspaceId] === 'file' ? views[workspaceId]?.path : undefined
}

/**
 * The apps a workspace can be opened in, the one ⌘O uses (the last chosen, else an editor, else
 * Finder), and how to open it: the file on screen, or else its folder.
 */
export function useOpenIn(workspaceId: string) {
  const query = useQuery<OpenApp[], ProtocolError>({
    queryKey: ['apps'],
    queryFn: async () => unwrap(await window.api.invoke('apps.list', {})).apps,
  })
  const chosen = useSetting(OPEN_IN_SETTING).value
  const choose = useSetSetting(OPEN_IN_SETTING)
  const apps = query.data ?? []
  const preferred =
    apps.find((app) => app.id === chosen) ??
    apps.find((app) => app.kind === 'editor') ??
    apps.find((app) => app.kind === 'finder')

  const open = async (app: OpenApp) => {
    const { set } = useOpenInErrors.getState()
    set(workspaceId, undefined)
    choose.mutate(app.id)
    try {
      unwrap(
        await window.api.invoke('workspaces.openIn', {
          workspaceId,
          appId: app.id,
          path: fileOnScreen(workspaceId),
        }),
      )
    } catch (error) {
      set(workspaceId, (error as ProtocolError).message)
    }
  }
  return { apps, preferred, open, refresh: () => void query.refetch() }
}
