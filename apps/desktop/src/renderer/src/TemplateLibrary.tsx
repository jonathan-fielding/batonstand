import { type ArtifactTemplate, type CommandOutput, previewUrl, unwrap } from '@batonstand/protocol'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useQuery } from '@tanstack/react-query'
import { Ellipsis } from 'lucide-react'
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Thumbnail } from './ArtifactViews.tsx'
import { useTemplateChange, useTemplates } from './artifacts.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { BUTTON, Switch } from './ui.tsx'

const ITEM = 'cursor-default rounded px-2 py-1 text-sm outline-none data-highlighted:bg-fg/10'
const FIELD = 'w-full rounded-md border border-border bg-bg px-2 py-1 text-sm'
const CODE = `${FIELD} font-mono text-xs`

/** What a new template's page starts as. */
const STARTER = `<!doctype html>
<html>
<head><title>My template</title></head>
<body>
<h1 id="title"></h1>
<script>
const data = artifact.data()
document.getElementById('title').textContent = (data && data.title) || ''
</script>
</body>
</html>
`

/** A modal dialog; Esc closes it. */
function Modal({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      onKeyDown={(event) => {
        // The browser's own Esc-to-close needs a focused window.
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
      className="m-auto max-h-[90vh] w-[min(44rem,90vw)] overflow-y-auto rounded-xl border border-border bg-bg p-4 text-fg shadow-2xl backdrop:bg-black/30"
    >
      <h2 className="pb-3 text-base font-medium">{title}</h2>
      {children}
    </dialog>
  )
}

function useTemplate(id: string | undefined) {
  return useQuery<CommandOutput<'artifacts.template'>, Error>({
    queryKey: ['artifact-template', id],
    queryFn: async () => unwrap(await window.api.invoke('artifacts.template', { id: id ?? '' })),
    enabled: id !== undefined,
    staleTime: 0,
  })
}

type Fields = Record<'name' | 'description' | 'instructions' | 'html' | 'sample', string>

/** A named field of the form, with a line about it. */
function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  /** The control, given the id that names it. */
  children: (id: string) => ReactNode
}) {
  const id = useId()
  return (
    <div className="flex flex-col gap-1 text-sm">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {hint && <p className="text-xs text-fg-muted">{hint}</p>}
      {children(id)}
    </div>
  )
}

/** The form of a new template, or of one's next version. */
function Form({ id, initial, onClose }: { id?: string; initial: Fields; onClose: () => void }) {
  const [fields, setFields] = useState(initial)
  const save = useTemplateChange('artifacts.saveTemplate')
  const set = (field: keyof Fields) => (event: { target: { value: string } }) =>
    setFields((current) => ({ ...current, [field]: event.target.value }))
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const { html, sample, ...rest } = fields
    save.mutate(
      { id, ...rest, html: html.trim() ? html : null, sample: sample.trim() ? sample : null },
      { onSuccess: onClose },
    )
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Field label="Name">
        {(id) => (
          <input
            id={id}
            required
            maxLength={64}
            value={fields.name}
            onChange={set('name')}
            className={FIELD}
          />
        )}
      </Field>
      <Field label="Description" hint="What it’s for; agents choose by it.">
        {(id) => (
          <input
            id={id}
            required
            maxLength={1024}
            value={fields.description}
            onChange={set('description')}
            className={FIELD}
          />
        )}
      </Field>
      <Field label="Instructions" hint="What an agent is told when it uses the template.">
        {(id) => (
          <textarea
            id={id}
            required
            rows={5}
            value={fields.instructions}
            onChange={set('instructions')}
            className={FIELD}
          />
        )}
      </Field>
      <Field
        label="Page"
        hint="HTML that draws artifact.data(), with no network. Leave empty for instructions alone."
      >
        {(id) => (
          <textarea
            id={id}
            rows={10}
            spellCheck={false}
            value={fields.html}
            onChange={set('html')}
            className={CODE}
          />
        )}
      </Field>
      <Field label="Sample data" hint="JSON the preview is drawn with.">
        {(id) => (
          <textarea
            id={id}
            rows={4}
            spellCheck={false}
            value={fields.sample}
            onChange={set('sample')}
            className={CODE}
          />
        )}
      </Field>
      {save.error && (
        <p role="alert" className="text-sm text-danger">
          {save.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={BUTTON}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={save.isPending}
          className="rounded-md bg-accent px-3 py-1 text-sm text-on-accent hover:opacity-90 disabled:opacity-40"
        >
          Save
        </button>
      </div>
    </form>
  )
}

function Editor({ id, onClose }: { id?: string; onClose: () => void }) {
  const found = useTemplate(id)
  // Only once it's read: the form starts from what's there.
  const template = found.isFetching ? undefined : found.data?.template
  return (
    <Modal title={id ? 'Edit template' : 'New template'} onClose={onClose}>
      {id === undefined ? (
        <Form
          initial={{ name: '', description: '', instructions: '', html: STARTER, sample: '' }}
          onClose={onClose}
        />
      ) : template ? (
        <Form
          id={id}
          initial={{ ...template, html: template.html ?? '', sample: template.sample ?? '' }}
          onClose={onClose}
        />
      ) : (
        <p className="text-sm text-fg-muted">{found.error?.message ?? 'Loading…'}</p>
      )}
    </Modal>
  )
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** A template's versions, any of which can be brought back. */
function History({ template, onClose }: { template: ArtifactTemplate; onClose: () => void }) {
  const found = useTemplate(template.id)
  const restore = useTemplateChange('artifacts.restoreTemplate')
  return (
    <Modal title={`History of ${template.name}`} onClose={onClose}>
      <ul aria-label="Versions" className="flex flex-col text-sm">
        {found.data?.versions.map(({ version, createdAt }) => (
          <li
            key={version}
            className="flex items-center gap-3 border-b border-border py-2 last:border-b-0"
          >
            <span>Version {version}</span>
            <span className="text-fg-muted">{day.format(createdAt)}</span>
            {version === found.data.template.version ? (
              <span className="ml-auto text-xs text-fg-muted">Current</span>
            ) : (
              <button
                type="button"
                aria-label={`Restore version ${version}`}
                disabled={restore.isPending}
                onClick={() => restore.mutate({ id: template.id, version })}
                className={`${BUTTON} ml-auto`}
              >
                Restore
              </button>
            )}
          </li>
        ))}
      </ul>
      {restore.error && (
        <p role="alert" className="text-sm text-danger">
          {restore.error.message}
        </p>
      )}
      <div className="flex justify-end pt-3">
        <button type="button" onClick={onClose} className={BUTTON}>
          Close
        </button>
      </div>
    </Modal>
  )
}

function Card({
  template,
  onEdit,
  onHistory,
  onDelete,
  onDuplicate,
  onExport,
  onEnable,
}: {
  template: ArtifactTemplate
  onEdit: () => void
  onHistory: () => void
  onDelete: () => void
  onDuplicate: () => void
  onExport: () => void
  onEnable: (enabled: boolean) => void
}) {
  const own = template.source === 'user'
  return (
    <li
      data-template={template.name}
      className="flex flex-col overflow-hidden rounded-lg border border-border"
    >
      {template.preview ? (
        <Thumbnail url={previewUrl(template.preview)} title={`Preview of ${template.name}`} />
      ) : (
        <p className="grid aspect-video place-content-center text-xs text-fg-muted">
          Instructions only
        </p>
      )}
      <div className="flex flex-1 flex-col gap-1 border-t border-border bg-bg-elevated px-3 py-2">
        <div className="flex items-center gap-2">
          <h3 className="truncate text-sm font-medium">{template.name}</h3>
          {!own && (
            <span className="shrink-0 rounded-full bg-fg/10 px-2 text-xs text-fg-muted">
              Built-in
            </span>
          )}
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger
              aria-label={`Actions for ${template.name}`}
              className="ml-auto shrink-0 rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
            >
              <Ellipsis className="size-4" aria-hidden />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
                className="z-50 min-w-36 rounded-md border border-border bg-bg-elevated p-1 text-fg shadow-lg"
              >
                {own && (
                  <DropdownMenu.Item className={ITEM} onSelect={onEdit}>
                    Edit
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item className={ITEM} onSelect={onDuplicate}>
                  Duplicate
                </DropdownMenu.Item>
                {own && (
                  <DropdownMenu.Item className={ITEM} onSelect={onHistory}>
                    History
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item className={ITEM} onSelect={onExport}>
                  Export…
                </DropdownMenu.Item>
                {own && (
                  <DropdownMenu.Item className={`${ITEM} text-danger`} onSelect={onDelete}>
                    Delete
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
        <p className="flex-1 text-xs text-fg-muted">{template.description}</p>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is the control */}
        <label className="flex items-center gap-2 text-xs">
          <Switch
            label={`Offer ${template.name} to agents`}
            checked={template.enabled}
            onChange={onEnable}
          />
          Offered to agents
        </label>
      </div>
    </li>
  )
}

/**
 * The templates: the built-in ones and the user's own, to try on, turn off,
 * change, and pass on as files.
 */
export function TemplateLibrary() {
  const list = useTemplates({ previews: true })
  const [editing, setEditing] = useState<{ id?: string }>()
  const [history, setHistory] = useState<string>()
  const [deleting, setDeleting] = useState<ArtifactTemplate>()
  const [done, setDone] = useState<string>()
  const enable = useTemplateChange('artifacts.setTemplateEnabled')
  const duplicate = useTemplateChange('artifacts.duplicateTemplate')
  const remove = useTemplateChange('artifacts.deleteTemplate')
  const write = useTemplateChange('artifacts.exportTemplate')
  const read = useTemplateChange('artifacts.importTemplates')
  const templates = list.data?.templates ?? []
  const shownHistory = templates.find((template) => template.id === history)

  const importFiles = async () => {
    const paths = await window.api.pickFiles({ title: 'Import templates' })
    if (paths.length === 0) return
    setDone(undefined)
    read.mutate(
      { paths },
      {
        onSuccess: ({ imported, failed }) =>
          setDone(
            [
              imported.length > 0 ? `Imported ${imported.join(', ')}.` : '',
              ...failed.map(({ file, message }) => `${file} wasn’t imported: ${message}`),
            ]
              .filter(Boolean)
              .join(' '),
          ),
      },
    )
  }
  const exportOne = async (template: ArtifactTemplate) => {
    const folder = await window.api.pickFolder({ title: `Export ${template.name} to` })
    if (!folder) return
    setDone(undefined)
    write.mutate({ id: template.id, folder }, { onSuccess: ({ path }) => setDone(`Saved ${path}`) })
  }
  const error = list.error ?? enable.error ?? duplicate.error ?? write.error ?? read.error

  return (
    <section aria-label="Templates" className="flex flex-col gap-3 pt-6">
      <header className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h2 className="text-sm font-medium">Templates</h2>
          <p className="text-sm text-fg-muted">
            Pages agents can fill with data. Mention one with @ in a message to ask for it.
          </p>
        </div>
        <button type="button" onClick={() => setEditing({})} className={BUTTON}>
          New template
        </button>
        <button type="button" onClick={() => void importFiles()} className={BUTTON}>
          Import…
        </button>
      </header>
      {done && (
        <p role="status" className="text-sm break-all text-fg-muted select-text">
          {done}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error.message}
        </p>
      )}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-4">
        {templates.map((template) => (
          <Card
            key={template.id}
            template={template}
            onEdit={() => setEditing({ id: template.id })}
            onHistory={() => setHistory(template.id)}
            onDelete={() => {
              remove.reset()
              setDeleting(template)
            }}
            onDuplicate={() => duplicate.mutate({ id: template.id })}
            onExport={() => void exportOne(template)}
            onEnable={(enabled) => enable.mutate({ id: template.id, enabled })}
          />
        ))}
      </ul>
      {editing && <Editor {...editing} onClose={() => setEditing(undefined)} />}
      {shownHistory && <History template={shownHistory} onClose={() => setHistory(undefined)} />}
      {deleting && (
        <ConfirmDialog
          title={`Delete the ${deleting.name} template?`}
          confirmLabel="Delete"
          cautious
          busy={remove.isPending}
          error={remove.error?.message}
          onCancel={() => setDeleting(undefined)}
          onConfirm={() =>
            remove.mutate({ id: deleting.id }, { onSuccess: () => setDeleting(undefined) })
          }
        >
          <p>This permanently deletes the template. Artifacts made from it keep their content.</p>
        </ConfirmDialog>
      )}
    </section>
  )
}
