import {
  type McpAuth,
  type McpServer,
  McpServerName,
  type McpStatus,
  type McpTransport,
  McpUrl,
} from '@batonstand/protocol'
import { Plus, X } from 'lucide-react'
import { useId, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { type SignInState, useMcpActions, useMcpServers, useMcpSignIn } from './mcp.ts'
import { BUTTON, ICON_BUTTON, PRIMARY, Switch } from './ui.tsx'

const AUTH: { value: McpAuth; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'oauth', label: 'Sign in (OAuth)' },
  { value: 'bearer', label: 'Bearer token' },
  { value: 'headers', label: 'Custom headers' },
]

const TRANSPORTS: { value: McpTransport; label: string }[] = [
  { value: 'http', label: 'Streamable HTTP' },
  { value: 'sse', label: 'Server-sent events (older)' },
]

const USAGE_LOGGING: { value: McpServer['usageLogging']; label: string }[] = [
  { value: 'count', label: 'Count only' },
  { value: 'name', label: 'Show server name' },
  { value: 'off', label: 'Don’t count' },
]

const field = 'rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text'

/** How a server answered, in words. */
function Answer({ status, auth }: { status: McpStatus; auth?: McpAuth }) {
  const count = status.tools.length
  if (status.state === 'connected') {
    return (
      <p className="text-xs text-fg-muted" title={status.tools.join('\n')}>
        Connected · {count === 1 ? '1 tool' : `${count} tools`}
      </p>
    )
  }
  const text =
    status.state === 'needs-auth'
      ? auth === undefined || auth === 'oauth'
        ? 'Needs signing in'
        : 'Refused. Check its token or headers.'
      : status.state === 'failed'
        ? `Couldn’t connect${status.error ? `: ${status.error}` : ''}`
        : status.state === 'pending'
          ? 'Still connecting'
          : 'Off'
  return <p className="text-xs break-words text-danger select-text">{text}</p>
}

function SigningIn({ signIn, stop }: { signIn: NonNullable<SignInState>; stop: () => void }) {
  if (signIn.state === 'failed') {
    return (
      <p role="alert" className="text-xs text-danger">
        {signIn.message}
      </p>
    )
  }
  if (signIn.state === 'done') return <p className="text-xs text-fg-muted">Signed in.</p>
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
      {signIn.state === 'waiting' ? 'Approve it in your browser.' : 'Starting the sign-in…'}
      {signIn.state === 'waiting' && (
        <button type="button" onClick={() => window.open(signIn.url)} className="underline">
          Open the page again
        </button>
      )}
      <button type="button" onClick={stop} className="underline">
        Stop waiting
      </button>
    </p>
  )
}

interface Header {
  key: number
  name: string
  value: string
}

/** Adding a server, or changing one. Saved secrets are never shown: blank keeps them. */
function ServerForm({ server, onClose }: { server?: McpServer; onClose: () => void }) {
  const { save } = useMcpActions()
  const [name, setName] = useState(server?.name ?? '')
  const [url, setUrl] = useState(server?.url ?? '')
  const [transport, setTransport] = useState<McpTransport>(server?.transport ?? 'http')
  const [auth, setAuth] = useState<McpAuth>(server?.auth ?? 'none')
  const [token, setToken] = useState('')
  const [headers, setHeaders] = useState<Header[]>(() =>
    (server?.headerNames.length ? server.headerNames : ['']).map((name, key) => ({
      key,
      name,
      value: '',
    })),
  )
  const ids = { name: useId(), url: useId() }
  const badName = name && McpServerName.safeParse(name).error?.issues[0]?.message
  const badUrl = url && !McpUrl.safeParse(url).success
  const kept = server && server.auth === auth
  const edit = (key: number, change: Partial<Header>) =>
    setHeaders(headers.map((h) => (h.key === key ? { ...h, ...change } : h)))

  return (
    <form
      aria-label={server ? `Edit ${server.name}` : 'Add a server'}
      className="flex flex-col gap-3 rounded-lg border border-border p-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate(
          {
            id: server?.id,
            name,
            url: url.trim(),
            transport,
            auth,
            ...(auth === 'bearer' && token && { token }),
            ...(auth === 'headers' && {
              headers: headers
                .filter((h) => h.name.trim())
                .map((h) => ({ name: h.name.trim(), ...(h.value && { value: h.value }) })),
            }),
          },
          { onSuccess: onClose },
        )
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.name} className="font-medium">
          Name
        </label>
        <input
          id={ids.name}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="my-server"
          spellCheck={false}
          // biome-ignore lint/a11y/noAutofocus: the form was just asked for
          autoFocus
          className={field}
        />
        {badName && (
          <p role="alert" className="text-xs text-danger">
            Use {badName}.
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.url} className="font-medium">
          URL
        </label>
        <input
          id={ids.url}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://example.com/mcp"
          spellCheck={false}
          className={field}
        />
        {badUrl && (
          <p role="alert" className="text-xs text-danger">
            Enter an https address, or http for a server on this Mac.
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1 font-medium">
          Connection
          <select
            aria-label="Connection"
            value={transport}
            onChange={(event) => setTransport(event.target.value as McpTransport)}
            className={`${field} font-normal`}
          >
            {TRANSPORTS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-medium">
          Authentication
          <select
            aria-label="Authentication"
            value={auth}
            onChange={(event) => setAuth(event.target.value as McpAuth)}
            className={`${field} font-normal`}
          >
            {AUTH.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {auth === 'bearer' && (
        <label className="flex flex-col gap-1 font-medium">
          Token
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={kept ? 'Leave blank to keep the saved one' : ''}
            autoComplete="off"
            className={`${field} font-normal`}
          />
        </label>
      )}
      {auth === 'headers' && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium">Headers</legend>
          {headers.map((header, index) => (
            <div key={header.key} className="flex items-center gap-2">
              <input
                aria-label={`Name of header ${index + 1}`}
                value={header.name}
                onChange={(event) => edit(header.key, { name: event.target.value })}
                placeholder="X-Api-Key"
                spellCheck={false}
                className={`${field} w-44`}
              />
              <input
                type="password"
                aria-label={`Value of header ${index + 1}`}
                value={header.value}
                onChange={(event) => edit(header.key, { value: event.target.value })}
                placeholder={
                  kept && server.headerNames.includes(header.name)
                    ? 'Leave blank to keep the saved one'
                    : 'Value'
                }
                autoComplete="off"
                className={`${field} min-w-0 flex-1`}
              />
              <button
                type="button"
                aria-label={`Remove header ${index + 1}`}
                onClick={() => setHeaders(headers.filter((h) => h.key !== header.key))}
                className={ICON_BUTTON}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setHeaders([...headers, { key: (headers.at(-1)?.key ?? 0) + 1, name: '', value: '' }])
            }
            className={`${BUTTON} flex items-center gap-1 self-start`}
          >
            <Plus className="size-3" aria-hidden />
            Add header
          </button>
        </fieldset>
      )}
      {save.error && (
        <p role="alert" className="text-danger">
          {save.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={BUTTON}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={!name || !url || !!badName || !!badUrl || save.isPending}
          className={PRIMARY}
        >
          Save
        </button>
      </div>
    </form>
  )
}

/** Agents & environment → MCP servers. */
export function McpSettingsPage() {
  const servers = useMcpServers()
  const { setEnabled, setUsageLogging, remove, check, signOut } = useMcpActions()
  const signingIn = useMcpSignIn(() => check.mutate())
  /** The server being edited; `new` for one being added. */
  const [editing, setEditing] = useState<string | null>(null)
  const [removing, setRemoving] = useState<McpServer | null>(null)
  const answer = (name: string, source: McpStatus['source']) =>
    check.data?.find((s) => s.name === name && s.source === source)
  const theirs = check.data?.filter((s) => s.source === 'claude') ?? []
  const error =
    servers.error ?? setEnabled.error ?? setUsageLogging.error ?? check.error ?? signOut.error

  return (
    <div className="flex flex-col gap-4">
      {servers.data?.length === 0 && editing !== 'new' && (
        <p className="text-sm text-fg-muted">No servers yet.</p>
      )}
      <ul aria-label="MCP servers" className="flex flex-col">
        {servers.data?.map((server) => {
          const status = server.enabled ? answer(server.name, 'app') : undefined
          const mine = signingIn.signIn?.id === server.id ? signingIn.signIn : undefined
          const underway = mine?.state === 'starting' || mine?.state === 'waiting'
          if (editing === server.id) {
            return (
              <li key={server.id} className="py-2">
                <ServerForm server={server} onClose={() => setEditing(null)} />
              </li>
            )
          }
          return (
            <li
              key={server.id}
              data-server={server.name}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3 last:border-b-0"
            >
              <div className="min-w-48 flex-1">
                <h3 className="text-sm font-medium">{server.name}</h3>
                <p className="truncate text-sm text-fg-muted select-text" title={server.url}>
                  {server.url}
                </p>
                {status && <Answer status={status} auth={server.auth} />}
                {mine && <SigningIn signIn={mine} stop={signingIn.stop} />}
                <label className="mt-1 flex items-center gap-2 text-xs text-fg-muted">
                  Usage logging
                  <select
                    aria-label={`Usage logging for ${server.name}`}
                    value={server.usageLogging}
                    onChange={(event) =>
                      setUsageLogging.mutate({
                        id: server.id,
                        usageLogging: event.target.value as McpServer['usageLogging'],
                      })
                    }
                    className={`${field} text-xs`}
                  >
                    {USAGE_LOGGING.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="flex items-center gap-2">
                {server.auth === 'oauth' && server.enabled && !underway && (
                  <>
                    {status?.state !== 'connected' && (
                      <button
                        type="button"
                        onClick={() => signingIn.start(server.id)}
                        className={BUTTON}
                      >
                        Sign in
                      </button>
                    )}
                    {status?.state !== 'needs-auth' && (
                      <button
                        type="button"
                        disabled={signOut.isPending}
                        onClick={() => {
                          signingIn.stop()
                          signOut.mutate(server.id, { onSuccess: () => check.mutate() })
                        }}
                        className={BUTTON}
                      >
                        Sign out
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  aria-label={`Edit ${server.name}`}
                  onClick={() => {
                    signingIn.stop()
                    setEditing(server.id)
                  }}
                  className={BUTTON}
                >
                  Edit
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${server.name}`}
                  onClick={() => setRemoving(server)}
                  className={BUTTON}
                >
                  Remove
                </button>
                <Switch
                  label={`Use ${server.name}`}
                  checked={server.enabled}
                  onChange={(enabled) => setEnabled.mutate({ id: server.id, enabled })}
                />
              </div>
            </li>
          )
        })}
      </ul>
      {editing === 'new' && <ServerForm onClose={() => setEditing(null)} />}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={editing === 'new'}
          onClick={() => setEditing('new')}
          className={PRIMARY}
        >
          Add server
        </button>
        <button
          type="button"
          disabled={check.isPending}
          onClick={() => check.mutate()}
          className={BUTTON}
        >
          {check.isPending ? 'Checking…' : 'Check connections'}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error.message}
        </p>
      )}
      {theirs.length > 0 && (
        <section aria-label="Set up in Claude Code" className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Also set up in Claude Code</h2>
          <p className="text-xs text-fg-muted">
            Chats get these too. Change them with Claude Code itself.
          </p>
          <ul className="flex flex-col gap-2">
            {theirs.map((status) => (
              <li key={status.name} data-server={status.name} className="text-sm">
                {status.name}
                <Answer status={status} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="text-xs text-fg-muted">
        Claude Code runs a server’s tools without asking, unless “Claude Code tool approvals” is on.
        Servers added with <code>claude mcp add</code>, and those a repository lists in{' '}
        <code>.mcp.json</code>, reach chats too. A repository’s settings can leave out any server
        added here.
      </p>
      <p className="text-xs text-fg-muted">
        Usage logging is what plugins that count how you use Batonstand hear of a server’s tools.
        “Show server name” lets them see its name. Nothing leaves this Mac through it.
      </p>
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          confirmLabel="Remove"
          cautious
          busy={remove.isPending}
          error={remove.error?.message}
          onCancel={() => {
            remove.reset()
            setRemoving(null)
          }}
          onConfirm={() => remove.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
        >
          <p>Its saved token or sign-in is removed with it.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
