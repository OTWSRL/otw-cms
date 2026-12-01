import {
  ACCOUNT_VERIFY_PATH,
  type AccountResolution,
  type ContentResolution,
} from '@otwdesign/core'
import {
  ForbiddenError,
  isSafeHref,
  PageRedirect,
  type PageMetadata,
  type SearchParams,
} from '@otwdesign/sdk'
import type { Metadata } from 'next'
import { cookies, headers } from 'next/headers'
import { forbidden, notFound, permanentRedirect, redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { cache } from 'react'
import { PAGE_FACTS_HEADER, pageFactsWanted, publishPageFacts, type PageFacts } from '../page-facts'
import { siteTemplates } from '../site-registry'
import { getKernel } from '../runtime/kernel'
import { getCurrentUser, signInCookies } from '../runtime/session'
import { AccountTemplate } from './account'
import { ConnectScreen } from './connect'
import { ArchiveTemplate, EntryTemplate } from './templates'
import {
  parseSearchParams,
  pathnameFromSegments,
  serializeSearchParams,
} from '../runtime/search-params'

/** What Next.js passes the storefront's routes: the path's segments and the query string. */
export interface SiteRouteProps {
  params: Promise<{ slug?: string[] }>
  searchParams: Promise<SearchParams>
}

// generateMetadata and the page both need the page; cache() runs the plugin's loader once.
// The user is looked up only if the page asks for it.
const loadPage = cache(async (pathname: string, query: string) => {
  const kernel = await getKernel()
  return kernel.resolvePage(pathname, parseSearchParams(query), {
    user: getCurrentUser,
    request: requestFacts,
  })
})

/** The request's cookies and headers, for a plugin's page that matched the path. */
async function requestFacts() {
  const [jar, all] = await Promise.all([cookies(), headers()])
  return { cookie: (name: string) => jar.get(name)?.value, headers: all }
}

/**
 * Tells a proxy that asked for this page to keep it what the page says of itself. Looks at the
 * request only while some proxy waits, so a site without a page cache never does.
 */
async function tellProxy(facts: PageFacts): Promise<void> {
  if (!pageFactsWanted()) return
  const id = (await headers()).get(PAGE_FACTS_HEADER)
  if (id) publishPageFacts(id, facts)
}

/**
 * A plugin's page, or how its loader answered instead: a redirect (to sign in, say), which Next
 * sends as a 307, or a 403.
 */
async function pluginPage(pathname: string, query: string) {
  try {
    return await loadPage(pathname, query)
  } catch (error) {
    if (error instanceof PageRedirect) {
      // Moved for good is a 308, which browsers and search engines remember; otherwise a 307.
      if (error.permanent) permanentRedirect(error.location)
      redirect(error.location)
    }
    if (error instanceof ForbiddenError) forbidden()
    throw error
  }
}

// The viewer matters here: previews and private entries are theirs to see.
const loadContent = cache(async (pathname: string, query: string) => {
  const [kernel, user] = await Promise.all([getKernel(), getCurrentUser()])
  return kernel.resolveContent(pathname, parseSearchParams(query), user)
})

// The account pages are the viewer's: signed in, the details; signed out, the sign-in form.
const loadAccount = cache(async (pathname: string, query: string) => {
  const [kernel, user] = await Promise.all([getKernel(), getCurrentUser()])
  // Only the page that asks for a sign-in's code reads that sign-in's cookies.
  const cookies = pathname === ACCOUNT_VERIFY_PATH ? await signInCookies() : undefined
  return kernel.resolveAccount(pathname, parseSearchParams(query), user, cookies)
})

/**
 * What the path shows: a plugin's page, then the account pages, then content (a page, a post, an
 * archive), as WordPress lets plugins' rewrite rules come first. A preview link is for content
 * wherever it points.
 */
async function resolve({ params, searchParams }: SiteRouteProps) {
  const { slug } = await params
  const pathname = pathnameFromSegments(slug)
  const query = await searchParams
  const serialized = serializeSearchParams(query)
  const preview = query.preview !== undefined
  const page = preview ? null : await pluginPage(pathname, serialized)
  const account = page || preview ? null : await loadAccount(pathname, serialized)
  const content = page || account ? null : await loadContent(pathname, serialized)
  return { slug, preview, page, account, content }
}

/** The page's title and description, from the plugin page or the content at this path. */
export async function generateSiteMetadata(props: SiteRouteProps): Promise<Metadata> {
  const { page, account, content } = await resolve(props)
  if (page) return headOf(await page.metadata())
  if (account) {
    const { title, referrer } = account.metadata
    return { title, robots: { index: false, follow: false }, ...(referrer ? { referrer } : {}) }
  }
  if (!content) return {}
  const { title, description, noindex, canonical } = content.metadata
  // The entry's own title, description and address, with what its template said over them. A
  // page that search engines are to skip (a preview, a private entry) stays skipped.
  return headOf({
    title,
    description,
    canonical,
    ...content.page,
    ...(noindex ? { robots: { index: false, follow: false } } : {}),
  })
}

/** A path on this site and nothing else: what a canonical address may be. */
const isSitePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.startsWith('/') &&
  !value.startsWith('//') &&
  !/[\\\s]/.test(value)

/**
 * What a plugin's page says of itself, as Next.js writes a page's head. Addresses a plugin got
 * from somewhere else are held to what's safe to print: a canonical is a path on this site, a
 * picture a path or an http(s) address.
 */
function headOf(page: PageMetadata): Metadata {
  const { title, description, canonical, robots, openGraph } = page
  const images = openGraph?.images?.filter(
    (image) => isSitePath(image.url) || (isSafeHref(image.url) && /^https?:/i.test(image.url)),
  )
  const kind = openGraph?.type
  return {
    title,
    description,
    ...(isSitePath(canonical) ? { alternates: { canonical } } : {}),
    ...(robots ? { robots: { index: robots.index ?? true, follow: robots.follow ?? true } } : {}),
    ...(openGraph
      ? {
          openGraph: {
            title: openGraph.title,
            description: openGraph.description,
            ...(kind === 'website' || kind === 'article' ? { type: kind } : {}),
            ...(images?.length
              ? {
                  images: images.map(({ url, width, height, alt }) => ({
                    url,
                    width,
                    height,
                    alt,
                  })),
                }
              : {}),
          },
        }
      : {}),
  }
}

/**
 * A page's structured data, one script per object. `<` is written as an escape, so nothing in
 * the data (a product's name, a review's text) can end the script and start markup of its own.
 */
function StructuredData({ data }: { data: PageMetadata['jsonLd'] }) {
  const items = data === undefined ? [] : Array.isArray(data) ? data : [data]
  return items.map((item, index) => (
    <script
      key={index}
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(item).replace(/</g, '\\u003c') }}
    />
  ))
}

/** Every site URL: a plugin's page, the content there, or the default home page. */
export async function SitePage(props: SiteRouteProps) {
  const { slug, preview, page, account, content } = await resolve(props)
  if (page) {
    await tellProxy({ tags: page.tags, personal: page.personal })
    const { Component, props: pageProps } = page
    // The site's own component for this page, if it has one: the plugin's `load` has run either
    // way, so the data and who may see it are the plugin's; the site decides only the look.
    const pages = (await siteTemplates())?.pages as
      Record<string, (props: typeof pageProps) => ReactNode | Promise<ReactNode>> | undefined
    const Shown = pages?.[page.key] ?? Component
    const { jsonLd, openGraph } = await page.metadata()
    return (
      <>
        {/* Next.js's metadata has no `product` kind, so the tag is written here; React moves a
            <meta> to the head wherever it's rendered. */}
        {openGraph?.type === 'product' && <meta property="og:type" content="product" />}
        <StructuredData data={jsonLd} />
        <Shown {...pageProps} />
      </>
    )
  }
  if (account) {
    // Someone's own, signed in or about to be.
    await tellProxy({ tags: [], personal: true })
    return <Account resolution={account} />
  }
  if (content) {
    await tellProxy({ tags: content.tags, personal: false })
    return (
      <>
        {content.page?.openGraph?.type === 'product' && (
          <meta property="og:type" content="product" />
        )}
        <StructuredData data={content.page?.jsonLd} />
        <Content resolution={content} />
      </>
    )
  }
  // A preview this viewer may not see is a 404, wherever it points, not the home page.
  if (!slug?.length && !preview) return <DefaultHome />
  notFound()
}

/**
 * The content in its template: the site's own (`src/cms/templates.tsx`), else a plugin's, else
 * the default, as a theme's templates win over a plugin's in WordPress.
 */
async function Content({ resolution }: { resolution: ContentResolution }) {
  const [kernel, own] = await Promise.all([getKernel(), siteTemplates()])
  if (resolution.view === 'single') {
    const Template =
      own?.single?.[resolution.name] ??
      own?.single?.['*'] ??
      (kernel.contentTemplate('single', resolution.name) as typeof EntryTemplate | undefined) ??
      EntryTemplate
    return <Template {...resolution.props} />
  }
  const Template =
    own?.[resolution.view]?.[resolution.name] ??
    own?.[resolution.view]?.['*'] ??
    (kernel.contentTemplate(resolution.view, resolution.name) as
      typeof ArchiveTemplate | undefined) ??
    ArchiveTemplate
  return <Template {...resolution.props} />
}

/** The account pages in the site's own template, or the default. */
async function Account({ resolution }: { resolution: AccountResolution }) {
  // Whether another site may see the account is asked by core's own screen, on every site.
  if (resolution.connect) return <ConnectScreen {...resolution.connect} />
  const Template = (await siteTemplates())?.account ?? AccountTemplate
  return <Template {...resolution.props} />
}

function DefaultHome() {
  return (
    <section>
      <h1>Your site is running</h1>
      <p>No plugin has claimed the home page yet. Install or activate one to add content here.</p>
    </section>
  )
}
