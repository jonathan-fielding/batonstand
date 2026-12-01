/** The page's nonce for style elements, in the packaged app (see main's security.ts). */
function pageNonce(): string | undefined {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="baton-style-nonce"]')
  // The dev server serves the placeholder as it is; there, inline styles are allowed anyway.
  return meta?.content && !meta.content.startsWith('__') ? meta.content : undefined
}

/**
 * Runs `work` with the page's nonce put on every `<style>` element it creates. xterm.js adds
 * its own while opening, which the content security policy would otherwise block. Only for
 * synchronous work, so nothing else's elements get it.
 */
export function withStyleNonce<T>(work: () => T): T {
  const nonce = pageNonce()
  if (!nonce) return work()
  const create = document.createElement
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const element = create.call(document, tag, options)
    if (tag.toLowerCase() === 'style') element.setAttribute('nonce', nonce)
    return element
  }) as typeof document.createElement
  try {
    return work()
  } finally {
    document.createElement = create
  }
}
