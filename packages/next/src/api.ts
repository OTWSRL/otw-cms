import { getKernel } from './runtime/kernel'

/** Every plugin API route lives under /api/p/{pluginId}; the kernel routes, guards and dispatches. */
async function handle(request: Request): Promise<Response> {
  const kernel = await getKernel()
  return kernel.handleApi(request)
}

export {
  handle as DELETE,
  handle as GET,
  // HEAD and OPTIONS reach the CMS too: it answers a browser's question before a request from
  // another site's page, which Next.js would otherwise answer itself, knowing nothing of it.
  handle as HEAD,
  handle as OPTIONS,
  handle as PATCH,
  handle as POST,
  handle as PUT,
}
