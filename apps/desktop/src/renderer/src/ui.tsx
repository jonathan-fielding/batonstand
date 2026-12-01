/**
 * The look the app's pages share, so that a button, a switch or a page's title is the same
 * wherever it is.
 */

/** An ordinary button. */
export const BUTTON =
  'rounded-md border border-border px-3 py-1 text-sm whitespace-nowrap hover:bg-fg/5 disabled:opacity-40 disabled:hover:bg-transparent'

/** The one thing a screen most expects to be pressed. */
export const PRIMARY =
  'rounded-md border border-accent bg-accent px-3 py-1 text-sm whitespace-nowrap text-on-accent hover:opacity-90 disabled:opacity-40'

/** A button that's only an icon. */
export const ICON_BUTTON = 'rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg'

/** A page's title. */
export const PAGE_TITLE = 'text-xl font-semibold'

/**
 * Something that's on or off, as a switch. To the browser and to screen readers it stays a
 * checkbox; its name is `label`, as what's beside it says what it does.
 */
export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      className="relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-fg/20 transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-white before:shadow before:transition-transform checked:bg-accent checked:before:translate-x-4 checked:before:bg-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-default disabled:opacity-40"
    />
  )
}
