import { getKernel } from './runtime/kernel'

/** `/sitemap.xml`: the index, naming the files under `/sitemaps/`. */
export async function sitemapIndex(request: Request): Promise<Response> {
  const kernel = await getKernel()
  return kernel.sitemap(request)
}

/** `/sitemaps/[...path]`: one file of the site's addresses. */
export async function sitemapFile(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const kernel = await getKernel()
  const { path } = await params
  return kernel.sitemap(request, path)
}

/** `/robots.txt`: keeps crawlers out of the admin and the API, and names the sitemap. */
export async function robots(request: Request): Promise<Response> {
  const kernel = await getKernel()
  return kernel.robots(request)
}
