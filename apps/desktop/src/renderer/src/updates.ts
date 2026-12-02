import {
  AUTO_DOWNLOAD_SETTING,
  SKIPPED_VERSION_SETTING,
  UPDATE_CHANNEL_SETTING,
  UPDATE_CHECKS_SETTING,
  UpdateChannel,
  type UpdatePreferences,
  type UpdateStatus,
} from '@batonstand/protocol'
import { useEffect, useMemo, useState } from 'react'
import { useSetting } from './settings.ts'

/** The update settings as stored, with their defaults; undefined until they're read. */
export function useUpdatePreferences(): UpdatePreferences | undefined {
  const checks = useSetting(UPDATE_CHECKS_SETTING).data
  const autoDownload = useSetting(AUTO_DOWNLOAD_SETTING).data
  const channel = useSetting(UPDATE_CHANNEL_SETTING).data
  const skipped = useSetting(SKIPPED_VERSION_SETTING).data
  return useMemo(() => {
    if ([checks, autoDownload, channel, skipped].includes(undefined)) return undefined
    const chosen = UpdateChannel.safeParse(channel)
    return {
      checks: checks !== false,
      autoDownload: autoDownload !== false,
      channel: chosen.success ? chosen.data : 'stable',
      skipped: typeof skipped === 'string' ? skipped : null,
    }
  }, [checks, autoDownload, channel, skipped])
}

/** Gives main the update settings, and again when they change. Once, at the top. */
export function useSyncUpdatePreferences(): void {
  const preferences = useUpdatePreferences()
  useEffect(() => {
    if (preferences) window.api.updates.configure(preferences)
  }, [preferences])
}

/** What the updater is doing. */
export function useUpdateStatus(): UpdateStatus | undefined {
  const [status, setStatus] = useState<UpdateStatus>()
  useEffect(() => {
    let live = true
    const stop = window.api.updates.onStatus(setStatus)
    void window.api.updates.getStatus().then((now) => {
      if (live) setStatus((heard) => heard ?? now)
    })
    return () => {
      live = false
      stop()
    }
  }, [])
  return status
}

/** A line for Settings about where the updater is. */
export function describeUpdateStatus(status: UpdateStatus | undefined): string {
  switch (status?.state) {
    case undefined:
    case 'idle':
      return 'Not checked yet.'
    case 'unavailable':
      return status.reason
    case 'checking':
      return 'Checking for updates…'
    case 'up-to-date':
      return `Up to date. Last checked ${new Date(status.checkedAt).toLocaleString()}.`
    case 'available':
      return `Batonstand ${status.release.version} is available.`
    case 'downloading':
      return `Downloading Batonstand ${status.release.version}… ${Math.floor(status.progress * 100)}%`
    case 'ready':
      return `Batonstand ${status.release.version} is ready: it’s installed when Batonstand restarts.`
    case 'failed':
      return status.release
        ? `Batonstand ${status.release.version} couldn’t be installed: ${status.message}`
        : `Couldn’t check for updates: ${status.message}`
  }
}
