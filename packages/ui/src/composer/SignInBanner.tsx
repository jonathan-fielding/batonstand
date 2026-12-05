import type { SignInProblem } from '@batonstand/protocol'
import { KeyRound } from 'lucide-react'
import { useState } from 'react'

export interface SignInBannerProps {
  problem: SignInProblem
  /** How many messages are waiting. */
  held: number
  /** Claude had started on the turn, so trying again carries on from there. */
  worked: boolean
  /** Opens a terminal that signs in; resolves false if it couldn't. */
  onSignIn: () => Promise<boolean>
  onRetry: () => void
  onOpenSettings: () => void
  /** An action is under way. */
  busy?: boolean
}

const BUTTON = 'rounded border border-border px-2 py-0.5 text-xs hover:bg-fg/10 disabled:opacity-50'
const PRIMARY =
  'rounded bg-accent px-2 py-0.5 text-xs font-medium text-on-accent hover:opacity-90 disabled:opacity-50'

const TITLES: Record<SignInProblem, string> = {
  expired: 'Sign in to Claude again',
  apiKey: 'Check your Anthropic API key',
  signedOut: 'Sign in to Claude',
}

/** Above the composer when Claude Code couldn't sign in: how to fix it, and carry on. */
export function SignInBanner({
  problem,
  held,
  worked,
  onSignIn,
  onRetry,
  onOpenSettings,
  busy,
}: SignInBannerProps) {
  const [signingIn, setSigningIn] = useState(false)
  const key = problem === 'apiKey'
  const next = worked ? 'carry on' : 'try again'
  const waiting =
    held === 0 ? '' : ` ${held === 1 ? '1 queued message is' : `${held} queued messages are`} held.`
  const detail = signingIn
    ? `Finish signing in using the terminal and your browser, then ${next}.`
    : key
      ? `Replace or remove it in Settings (or the ANTHROPIC_API_KEY your shell sets), then ${next}.`
      : `Sign in here, or add an Anthropic API key in Settings, then ${next}.`
  const retry = (
    <button
      type="button"
      disabled={busy}
      onClick={onRetry}
      className={signingIn ? PRIMARY : BUTTON}
    >
      {worked ? 'Carry on' : 'Try again'}
    </button>
  )
  return (
    <section
      aria-label="Claude sign-in"
      data-testid="sign-in"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/50 bg-bg-elevated px-3 py-2"
    >
      <KeyRound className="size-4 shrink-0 text-warning" aria-hidden />
      <div role="status" className="min-w-48 flex-1">
        <p className="text-sm">{TITLES[problem]}</p>
        <p className="text-xs text-fg-muted">
          {detail}
          {waiting}
        </p>
      </div>
      <div className="flex shrink-0 gap-1.5">
        {!key && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              if (await onSignIn()) setSigningIn(true)
            }}
            className={signingIn ? BUTTON : PRIMARY}
          >
            Sign in
          </button>
        )}
        <button
          type="button"
          onClick={onOpenSettings}
          className={key && !signingIn ? PRIMARY : BUTTON}
        >
          {key ? 'Open Settings' : 'Use an API key'}
        </button>
        {retry}
      </div>
    </section>
  )
}
