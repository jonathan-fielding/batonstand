import {
  DEFAULT_NPM_REGISTRY,
  DISABLE_EXTENSIONS_SETTING,
  describePermission,
  EXTENSION_PLAN_SETTING,
  type ExtensionInfo,
  groupPermissions,
  type InstalledPlugin,
  NPM_REGISTRY_SETTING,
  NpmName,
  type PluginListing,
  type PluginPreview,
  type Provenance,
  REQUIRE_PROVENANCE_SETTING,
  registryAllowed,
  type SettingValue,
} from '@batonstand/protocol'
import { ShieldCheck, TriangleAlert } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useExtensionActions, useExtensions } from './extensions.ts'
import { useInstall, useInstalledPlugins, usePluginActions, usePluginSearch } from './plugins.ts'
import { useSetSetting, useSetting } from './settings.ts'
import { BUTTON, PRIMARY, Switch } from './ui.tsx'

const field = 'rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text'

/** A web address as a link that opens in the browser, shown without its scheme. */
function Link({ url }: { url: string }) {
  return (
    <button
      type="button"
      onClick={() => window.open(url)}
      className="max-w-full truncate underline hover:text-fg"
    >
      {url.replace(/^https:\/\//, '')}
    </button>
  )
}

function Source({ provenance }: { provenance: Provenance | null }) {
  if (!provenance) {
    return (
      <span className="flex items-center gap-1 text-warning">
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
        No provenance
      </span>
    )
  }
  return (
    <span className="flex items-center gap-1 text-success">
      <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
      Built from {provenance.repository} by {provenance.builder}
    </span>
  )
}

/** What an extension adds, its commands said on one line. */
function foldCommands(adds: string[]): string[] {
  const COMMAND = 'Command: '
  const commands = adds.filter((one) => one.startsWith(COMMAND))
  if (commands.length < 2) return adds
  const first = adds.indexOf(commands[0] ?? '')
  const others = adds.filter((one) => !one.startsWith(COMMAND))
  const folded = `Commands in the palette (⌘K): ${commands.map((one) => one.slice(COMMAND.length)).join('; ')}`
  return [...others.slice(0, first), folded, ...others.slice(first)]
}

/** What an extension brings and what it's asking to be allowed. */
function ExtensionTerms({ preview }: { preview: PluginPreview }) {
  return (
    <>
      <div role="note" className="rounded-md border border-warning p-2">
        <p className="flex items-center gap-1 font-medium text-warning">
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
          An extension is code
        </p>
        <p className="mt-1">
          It runs on your Mac with the access you have. Permissions limit what it can do through
          Batonstand, not what its code can do by itself. Install it only if you trust its
          publisher.
        </p>
      </div>
      <div>
        <p className="font-medium">What it asks to do</p>
        <ul aria-label="Permissions" className="mt-1 flex flex-col gap-2 select-text">
          {groupPermissions(preview.permissions).map(({ title, items }) => (
            <li key={title}>
              <p className="text-fg-muted">{title}</p>
              <ul aria-label={title} className="list-disc pl-5">
                {items.map((item) => (
                  <li key={item} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            </li>
          ))}
          {preview.permissions.length === 0 && <li>Nothing through Batonstand</li>}
        </ul>
      </div>
      {preview.adds.length > 0 && (
        <div>
          <p className="font-medium">What it adds</p>
          <ul aria-label="Adds" className="list-disc pl-5 select-text">
            {foldCommands(preview.adds).map((added) => (
              <li key={added}>{added}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

/** The package fetched and checked: what it is, and whether to install it. */
function InstallDialog({
  preview,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  preview: PluginPreview
  busy: boolean
  error?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const { provenance, warnings } = preview
  const verb = !preview.replaces ? 'Install' : preview.folder ? 'Reload' : 'Update'
  return (
    <ConfirmDialog
      title={`${verb} ${preview.name} ${preview.version}?`}
      confirmLabel={verb}
      busy={busy}
      error={error}
      cautious={preview.kind === 'extension' || !provenance || warnings.length > 0}
      wide
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className="flex flex-col gap-1 text-fg-muted select-text">
        {preview.description && <p>{preview.description}</p>}
        {!preview.folder && <p>Published by {preview.publisher}</p>}
        {preview.repository && (
          <p>
            <Link url={preview.repository} />
          </p>
        )}
        {preview.replaces && <p>Replaces version {preview.replaces}.</p>}
      </div>
      {preview.folder ? (
        <div role="note" className="rounded-md border border-warning p-2">
          <p className="break-all select-text">From the folder {preview.folder}</p>
          <p className="mt-1">
            Nothing vouches for what’s in it. It’s copied as it is now, and never updates by itself.
          </p>
        </div>
      ) : provenance ? (
        <Source provenance={provenance} />
      ) : (
        <div role="note" className="rounded-md border border-warning p-2">
          <Source provenance={null} />
          <p className="mt-1">
            npm has no signed record of where this package was built, or from what code.
          </p>
        </div>
      )}
      {preview.kind === 'extension' ? (
        <ExtensionTerms preview={preview} />
      ) : (
        <p>
          {preview.themes.length === 1 ? 'Theme' : 'Themes'}: {preview.themes.join(', ')}. A theme
          is colours and fonts: it can’t run code.
        </p>
      )}
      {warnings.length > 0 && (
        <ul aria-label="Warnings" className="list-disc pl-5 text-warning select-text">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  )
}

/** A package's line: what it is on the left, what can be done with it on the right. */
function Item({
  name,
  version,
  children,
  actions,
}: {
  name: string
  version: string
  children: ReactNode
  actions: ReactNode
}) {
  return (
    <li
      data-plugin={name}
      className="flex items-start gap-4 border-b border-border py-3 last:border-b-0"
    >
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1 text-sm text-fg-muted">
        <h4 className="font-medium break-all text-fg select-text">
          {name} <span className="font-normal text-fg-muted">{version}</span>
        </h4>
        {children}
      </div>
      <div className="flex shrink-0 items-center gap-2">{actions}</div>
    </li>
  )
}

type Install = ReturnType<typeof useInstall>

/** One of an extension's settings, saved as it's switched or with its button. */
function ExtensionSetting({
  name,
  setting,
}: {
  name: string
  setting: ExtensionInfo['settings'][number]
}) {
  const { setSetting } = useExtensionActions()
  /** What's being typed; null shows the stored value. */
  const [draft, setDraft] = useState<string | null>(null)
  const { key, type, title, description, value } = setting
  const save = (next: SettingValue | null) =>
    setSetting.mutate({ name, key, value: next }, { onSuccess: () => setDraft(null) })
  const shown = draft ?? (value === null ? '' : String(value))
  const wrong = type === 'number' && shown.trim() !== '' && !Number.isFinite(Number(shown))
  return (
    <div className="flex w-full flex-wrap items-start gap-3">
      <div className="min-w-40 flex-1">
        <p className="text-fg">{title}</p>
        {description && <p>{description}</p>}
        {setSetting.error && (
          <p role="alert" className="text-danger">
            {setSetting.error.message}
          </p>
        )}
      </div>
      {type === 'boolean' ? (
        <Switch label={title} checked={(value ?? setting.default) === true} onChange={save} />
      ) : (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (wrong) return
            // Emptied: back to the default.
            if (shown.trim() === '') save(null)
            else save(type === 'number' ? Number(shown) : shown)
          }}
        >
          <input
            aria-label={title}
            inputMode={type === 'number' ? 'decimal' : undefined}
            value={shown}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={setting.default === null ? '' : String(setting.default)}
            spellCheck={false}
            className={`w-56 ${field}`}
          />
          <button type="submit" disabled={wrong || draft === null} className={BUTTON}>
            Save
          </button>
        </form>
      )}
    </div>
  )
}

/** What an installed extension may do, how it's doing, and its settings. */
function ExtensionDetails({
  plugin,
  extension,
  allOff,
}: {
  plugin: InstalledPlugin
  /** Undefined while it's turned off. */
  extension: ExtensionInfo | undefined
  /** No extension runs, whatever its own switch says. */
  allOff: boolean
}) {
  const { restart, forgetAddress } = useExtensionActions()
  const allowed = plugin.permissionsGranted.map(describePermission)
  return (
    <>
      <p>Extension. Allowed: {allowed.length > 0 ? allowed.join('; ') : 'nothing'}.</p>
      {allOff && plugin.enabled && <p className="text-warning">Not running: extensions are off.</p>}
      {extension && extension.addresses.length > 0 && (
        <ul aria-label="Addresses you allowed" className="flex flex-col gap-1">
          {extension.addresses.map((address) => (
            <li key={address} className="flex flex-wrap items-center gap-2">
              <span className="break-all select-text">You let it connect to {address}</span>
              <button
                type="button"
                disabled={forgetAddress.isPending}
                onClick={() => forgetAddress.mutate({ name: plugin.name, address })}
                className={BUTTON}
              >
                Forget
              </button>
            </li>
          ))}
        </ul>
      )}
      {extension?.status === 'failed' && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-danger select-text">
            Not working. {extension.error}
          </p>
          <button
            type="button"
            disabled={restart.isPending}
            onClick={() => restart.mutate(plugin.name)}
            className={BUTTON}
          >
            Restart
          </button>
        </div>
      )}
      {extension && extension.settings.length > 0 && (
        <fieldset className="flex w-full flex-col gap-2">
          <legend className="sr-only">Settings of {plugin.name}</legend>
          {extension.settings.map((setting) => (
            <ExtensionSetting key={setting.key} name={plugin.name} setting={setting} />
          ))}
        </fieldset>
      )}
    </>
  )
}

function Installed({ install }: { install: Install }) {
  const extensions = useExtensions().data
  const list = useInstalledPlugins()
  const disabled = useSetting(DISABLE_EXTENSIONS_SETTING).data === true
  const allOff = disabled || list.data?.safeMode === true
  const { setEnabled, remove, checkUpdates } = usePluginActions()
  const [removing, setRemoving] = useState<InstalledPlugin>()
  const plugins = list.data?.plugins ?? []
  const error = list.error ?? setEnabled.error ?? checkUpdates.error
  const checked = list.data?.checkedAt
  return (
    <section aria-label="Installed" className="border-b border-border py-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-sm font-medium">Installed</h2>
        {plugins.length > 0 && (
          <>
            <span role="status" className="text-xs text-fg-muted">
              {checkUpdates.isPending
                ? 'Checking…'
                : checked
                  ? `Checked ${new Date(checked).toLocaleString()}`
                  : ''}
            </span>
            <button
              type="button"
              disabled={checkUpdates.isPending}
              onClick={() => checkUpdates.mutate()}
              className={BUTTON}
            >
              Check for updates
            </button>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error.message}
        </p>
      )}
      {list.data && plugins.length === 0 && (
        <p className="mt-2 text-sm text-fg-muted">Nothing yet. Plugins you install appear here.</p>
      )}
      <ul>
        {plugins.map((plugin) => (
          <Item
            key={plugin.name}
            name={plugin.name}
            version={plugin.version}
            actions={
              <>
                {plugin.update && (
                  <button
                    type="button"
                    disabled={install.prepare.isPending}
                    onClick={() =>
                      install.prepare.mutate({
                        name: plugin.name,
                        version: plugin.update?.version,
                      })
                    }
                    className={PRIMARY}
                  >
                    Review update
                  </button>
                )}
                {plugin.folder && (
                  <button
                    type="button"
                    disabled={install.prepareFolder.isPending}
                    onClick={() => plugin.folder && install.prepareFolder.mutate(plugin.folder)}
                    className={BUTTON}
                  >
                    Reload
                  </button>
                )}
                <button type="button" onClick={() => setRemoving(plugin)} className={BUTTON}>
                  Remove
                </button>
                <Switch
                  label={`Use ${plugin.name}`}
                  checked={plugin.enabled}
                  onChange={(enabled) => setEnabled.mutate({ name: plugin.name, enabled })}
                />
              </>
            }
          >
            {plugin.folder ? (
              <p className="break-all text-warning select-text">From the folder {plugin.folder}</p>
            ) : (
              <>
                <p>Published by {plugin.publisher}</p>
                <Source provenance={plugin.provenance} />
              </>
            )}
            {plugin.repository && <Link url={plugin.repository} />}
            {plugin.kind === 'extension' && (
              <ExtensionDetails
                plugin={plugin}
                extension={extensions?.find((one) => one.name === plugin.name)}
                allOff={allOff}
              />
            )}
            {plugin.update && (
              <div className="text-warning">
                <p>Version {plugin.update.version} needs your approval:</p>
                <ul className="list-disc pl-5">
                  {plugin.update.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}
            {plugin.deprecated && <p className="text-warning">Deprecated: {plugin.deprecated}</p>}
            {plugin.unpublished && (
              <p className="text-danger">
                No longer on npm, so it was turned off. Turn it on only if you trust it.
              </p>
            )}
          </Item>
        ))}
      </ul>
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          confirmLabel="Remove"
          cautious
          busy={remove.isPending}
          error={remove.error?.message}
          onConfirm={() =>
            remove.mutate(removing.name, { onSuccess: () => setRemoving(undefined) })
          }
          onCancel={() => {
            remove.reset()
            setRemoving(undefined)
          }}
        >
          <p>
            {removing.kind === 'theme'
              ? 'Its themes go with it. A theme of its that’s in use gives way to the app’s own.'
              : 'Its settings, stored data and secrets are deleted with it.'}
          </p>
        </ConfirmDialog>
      )}
    </section>
  )
}

function Result({ listing, install }: { listing: PluginListing; install: Install }) {
  const installed = useInstalledPlugins().data?.plugins.find((p) => p.name === listing.name)
  const current = installed?.version === listing.version
  return (
    <Item
      name={listing.name}
      version={listing.version}
      actions={
        <button
          type="button"
          disabled={listing.kind === null || current || install.prepare.isPending}
          onClick={() => install.prepare.mutate({ name: listing.name, version: listing.version })}
          className={BUTTON}
        >
          {current ? 'Installed' : installed ? 'Update' : 'Install'}
        </button>
      }
    >
      {listing.description && <p className="select-text">{listing.description}</p>}
      <p>
        Published by {listing.publisher}
        {listing.weeklyDownloads !== null &&
          ` · ${listing.weeklyDownloads.toLocaleString()} downloads a week`}
      </p>
      <p className={listing.hasProvenance ? '' : 'text-warning'}>
        {listing.hasProvenance ? 'Has provenance, checked when installing' : 'No provenance'}
      </p>
      {listing.repository && <Link url={listing.repository} />}
      <p>
        {listing.kind === 'extension'
          ? 'Extension: code that runs on your Mac'
          : listing.kind === 'theme'
            ? 'Theme'
            : 'Not a Batonstand plugin.'}
      </p>
    </Item>
  )
}

function Find({ install }: { install: Install }) {
  const search = usePluginSearch()
  const error = install.prepare.error ?? install.prepareFolder.error ?? search.error
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  /** `name`, or `name@version`. */
  const at = name.trim().lastIndexOf('@')
  const wanted =
    at > 0
      ? { name: name.trim().slice(0, at), version: name.trim().slice(at + 1) }
      : { name: name.trim() }
  return (
    <section aria-label="Find plugins" className="border-b border-border py-4">
      <h2 className="text-sm font-medium">Find plugins</h2>
      <p className="mt-1 text-sm text-fg-muted">
        The npm registry is asked only when you search, install or check for updates.
      </p>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          search.mutate(query.trim())
        }}
      >
        <input
          type="search"
          aria-label="Search npm"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search npm, or leave empty to see all"
          spellCheck={false}
          className={`min-w-0 flex-1 ${field}`}
        />
        <button type="submit" disabled={search.isPending} className={BUTTON}>
          {search.isPending ? 'Searching…' : 'Search'}
        </button>
      </form>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (NpmName.safeParse(wanted.name).success) install.prepare.mutate(wanted)
        }}
      >
        <input
          aria-label="Package name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Or a package’s name, such as @acme/plugin@1.0.0"
          spellCheck={false}
          className={`min-w-0 flex-1 ${field}`}
        />
        <button
          type="submit"
          disabled={!NpmName.safeParse(wanted.name).success || install.prepare.isPending}
          className={BUTTON}
        >
          Install
        </button>
      </form>
      {install.prepare.isPending && (
        <p role="status" className="mt-2 text-sm text-fg-muted">
          Downloading and checking {install.prepare.variables?.name}…
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={install.prepareFolder.isPending}
          onClick={async () => {
            const path = await window.api.pickFolder({ title: 'Choose a plugin’s folder' })
            if (path) install.prepareFolder.mutate(path)
          }}
          className={BUTTON}
        >
          Load from folder…
        </button>
        <p className="text-sm text-fg-muted">For a plugin you’re developing.</p>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger select-text">
          {error.message}
        </p>
      )}
      {search.data && (
        <ul aria-label="Search results" className="mt-2">
          {search.data.map((listing) => (
            <Result key={listing.name} listing={listing} install={install} />
          ))}
        </ul>
      )}
      {search.data?.length === 0 && (
        <p className="mt-2 text-sm text-fg-muted">No packages found.</p>
      )}
    </section>
  )
}

function Options() {
  const disabled = useSetting(DISABLE_EXTENSIONS_SETTING).data === true
  const setDisabled = useSetSetting(DISABLE_EXTENSIONS_SETTING)
  const required = useSetting(REQUIRE_PROVENANCE_SETTING).data === true
  const setRequired = useSetSetting(REQUIRE_PROVENANCE_SETTING)
  const planFirst = useSetting(EXTENSION_PLAN_SETTING).data !== false
  const setPlanFirst = useSetSetting(EXTENSION_PLAN_SETTING)
  const stored = useSetting(NPM_REGISTRY_SETTING)
  const setRegistry = useSetSetting(NPM_REGISTRY_SETTING)
  /** What's being typed; null shows the stored value. */
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? (typeof stored.data === 'string' ? stored.data : '')
  const wrong = value.trim() !== '' && !registryAllowed(value.trim())
  return (
    <>
      <div className="flex items-start gap-6 border-b border-border py-4">
        <div className="min-w-48 flex-1">
          <h2 className="text-sm font-medium">Disable all extensions</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Stop every extension until this is switched back. Themes stay. If one stops the app from
            working, hold ⌥ while opening Batonstand to start without extensions and installed
            themes.
          </p>
        </div>
        <Switch
          label="Disable all extensions"
          checked={disabled}
          onChange={(on) => setDisabled.mutate(on)}
        />
      </div>
      <div className="flex items-start gap-6 border-b border-border py-4">
        <div className="min-w-48 flex-1">
          <h2 className="text-sm font-medium">Plan first for extensions</h2>
          <p className="mt-1 text-sm text-fg-muted">
            When an extension sends a message, the agent makes a plan and waits for you to approve
            it. An extension may pass on words someone else wrote, such as a ticket’s.
          </p>
        </div>
        <Switch
          label="Plan first for extensions"
          checked={planFirst}
          onChange={(on) => setPlanFirst.mutate(on)}
        />
      </div>
      <div className="flex items-start gap-6 border-b border-border py-4">
        <div className="min-w-48 flex-1">
          <h2 className="text-sm font-medium">Require provenance</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Refuse packages with no signed record of where they were built.
          </p>
        </div>
        <Switch
          label="Require provenance"
          checked={required}
          onChange={(on) => setRequired.mutate(on)}
        />
      </div>
      <div className="flex flex-wrap items-start gap-6 py-4">
        <div className="min-w-48 flex-1">
          <h2 className="text-sm font-medium">Registry</h2>
          <p className="mt-1 text-sm text-fg-muted">
            Another address for a mirror of npm. Leave empty for npm’s own.
          </p>
          {wrong && (
            <p role="alert" className="mt-1 text-sm text-danger">
              An https address, or http on this Mac.
            </p>
          )}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (wrong) return
            setRegistry.mutate(value.trim())
            setDraft(null)
          }}
        >
          <input
            aria-label="Registry address"
            value={value}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={DEFAULT_NPM_REGISTRY}
            spellCheck={false}
            className={`w-64 ${field}`}
          />
          <button type="submit" disabled={wrong || draft === null} className={BUTTON}>
            Save
          </button>
        </form>
      </div>
    </>
  )
}

/** General → Plugins: themes and extensions installed from npm. */
export function PluginsPage() {
  const install = useInstall()
  const safeMode = useInstalledPlugins().data?.safeMode === true
  return (
    <>
      {safeMode && (
        <p role="note" className="mt-4 rounded-md border border-warning p-3 text-sm">
          Safe mode: no extension runs, and only the app’s own themes are offered. Quit Batonstand
          and open it again to leave safe mode. You can turn off or remove a plugin here first.
        </p>
      )}
      <Installed install={install} />
      <Find install={install} />
      <Options />
      {install.preview && (
        <InstallDialog
          preview={install.preview}
          busy={install.confirm.isPending}
          error={install.confirm.error?.message}
          onConfirm={() => install.preview && install.confirm.mutate(install.preview.token)}
          onCancel={install.cancel}
        />
      )}
    </>
  )
}
