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
 * Who may put which of the site's answers in a frame: every answer by the site itself only
 * (`X-Frame-Options: SAMEORIGIN`, and nothing else, so a policy set elsewhere stays), the
 * account's pages by nobody, the admin by itself. `withCms()` adds them after the site's own
 * headers, so a site's `X-Frame-Options` never loosens them (its own `DENY` is kept); a site
 * frees a page for another site with a `Content-Security-Policy: frame-ancestors …` of its
 * own, which browsers follow in its place. They are the outer layer: what acts refuses a
 * framed click itself (`embeddable` on a plugin's route says when a frame is its place).
 */
export declare const FRAME_RULES: readonly {
  source: string
  headers: readonly { key: string; value: string }[]
}[]
