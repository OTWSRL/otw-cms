import type { NextConfig } from 'next'

/** The CMS's own packages, which `withCms()` has Next.js compile from source. */
export declare const CORE_PACKAGES: readonly string[]

/**
 * The Next.js settings a CMS site needs, merged into the site's own. With `CMS_STANDALONE=1`, as
 * the site's Dockerfile builds, Next.js writes a standalone server: only the files the site runs
 * on, for a small image.
 */
export declare function withCms(
  nextConfig?: NextConfig,
  options?: { config?: string; env?: Record<string, string | undefined> },
): NextConfig

/**
 * Which pages may be put in a frame, and by whom: every page by the site itself only, the
 * account's by nobody. `CMS_FRAMES=any` leaves out the rule for every page, for a site meant
 * to be shown inside others; the account and the admin keep theirs.
 */
export declare const FRAME_RULES: readonly {
  source: string
  headers: readonly { key: string; value: string }[]
}[]
