/**
 * What the site's `instrumentation.ts` (written by `cms generate`) exports: Next.js calls it once
 * when the server starts. It installs OpenTelemetry for the CMS, which records requests only
 * while a plugin has enabled tracing, starts noting which address each request's connection
 * comes from, for the routes that limit how often one visitor may call them, and says what the
 * site's proxy settings leave wrong, in the start's own log and before any request.
 */
export async function register(): Promise<void> {
  // Next.js compiles this file for the Edge runtime too, with NEXT_RUNTIME inlined, so the
  // dynamic import drops out of that bundle. A static import of anything Node-only, even a
  // re-export, would land in both: cmsTracing() lives in @otwdesign/next/tracing for that reason.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerTracing } = await import('./runtime/tracing')
    registerTracing()
    // From the server's start, so the first request is noted like every other.
    const { watchClientAddresses } = await import('@otwdesign/core')
    watchClientAddresses()
    // A site that counts every visitor as its proxy is told when it starts, not when the
    // first visitor is refused.
    const { sayProxySettings } = await import('./runtime/settings')
    sayProxySettings()
  }
}
