/** What a rendered page says of itself to a proxy that keeps pages. */
export interface PageFacts {
  /** What the page shows, to forget it by; none means "forget it whenever anything changes". */
  tags: readonly string[]
  /** The page is its visitor's own: never keep it for another. */
  personal: boolean
}

/** The header a proxy sends with its own request for a page, naming where the facts go. */
export const PAGE_FACTS_HEADER = 'x-cms-page-facts'

// A server component can't set a header, so a page's facts travel through memory the proxy and
// the pages share, as the booted kernel does. Only ids a proxy registered are filled in, so a
// visitor who sends the header fills nothing; where the two don't share memory, a proxy gets no
// facts and treats the page as untagged.
type Shared = typeof globalThis & { __cmsPageFacts?: Map<string, PageFacts | null> }
const pending = (): Map<string, PageFacts | null> =>
  ((globalThis as Shared).__cmsPageFacts ??= new Map())

/**
 * Says a page is about to be asked for under `id` (random, sent as `PAGE_FACTS_HEADER`), so its
 * facts are kept when it renders. Follow every call with `takePageFacts()`.
 */
export function expectPageFacts(id: string): void {
  pending().set(id, null)
}

/** The facts of the page asked for under `id`, if it rendered here and said any; forgets the id. */
export function takePageFacts(id: string): PageFacts | undefined {
  const facts = pending().get(id)
  pending().delete(id)
  return facts ?? undefined
}

/** Whether any proxy is waiting for a page's facts: when none is, a render doesn't look. */
export function pageFactsWanted(): boolean {
  return ((globalThis as Shared).__cmsPageFacts?.size ?? 0) > 0
}

/** Keeps a rendered page's facts for the proxy that asked under `id`; ignores any other id. */
export function publishPageFacts(id: string, facts: PageFacts): void {
  const waiting = pending()
  if (waiting.has(id)) waiting.set(id, facts)
}
