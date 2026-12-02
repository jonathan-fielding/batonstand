/** Whether every word typed appears in a settings page's title, description or keywords. */
export function pageMatches(
  page: { title: string; description: string; keywords: string },
  query: string,
): boolean {
  const text = `${page.title} ${page.description} ${page.keywords}`.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word))
}
