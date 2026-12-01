import type { BackendCrash } from '@batonstand/protocol'
import { useState } from 'react'

function describe(crash: BackendCrash): string {
  const time = new Date(crash.at).toLocaleTimeString()
  return crash.reason === 'start-timeout'
    ? `${time}: didn't start in time`
    : `${time}: exited with code ${crash.exitCode}`
}

export function BackendErrorScreen({ crashes }: { crashes: BackendCrash[] }) {
  const [restarting, setRestarting] = useState(false)
  return (
    <main className="mx-auto mt-[15vh] max-w-xl space-y-4 px-6" role="alert">
      <h1 className="text-2xl font-semibold">Batonstand's backend keeps stopping</h1>
      <p>It crashed {crashes.length} times in the last minute, so it won't be restarted again.</p>
      <ul className="list-disc pl-5 tabular-nums text-fg-muted">
        {crashes.map((crash) => (
          <li key={crash.at}>{describe(crash)}</li>
        ))}
      </ul>
      <button
        type="button"
        className="rounded-md bg-accent px-3 py-1.5 text-on-accent disabled:opacity-60"
        disabled={restarting}
        onClick={() => {
          setRestarting(true)
          void window.api.backend.restart().finally(() => setRestarting(false))
        }}
      >
        Restart backend
      </button>
    </main>
  )
}
