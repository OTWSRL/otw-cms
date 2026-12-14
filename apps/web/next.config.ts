import { withCms } from '@otwdesign/next/config'

// withCms() adds what the CMS needs (compiling it and the plugins in cms.config.json); put this
// site's own Next.js settings in the object.
export default withCms({
  // Headers of the site's own, written as owners write them, under addresses nothing else
  // uses: e2e/frames.spec.ts reads what a built site sends for each, since which rule wins
  // is the framework's doing and only a served answer shows it.
  async headers() {
    return [
      // Tries to open its pages to every site, in a letter case of its own, with a policy.
      {
        source: '/own-headers/open/:path*',
        headers: [
          { key: 'X-FRAME-Options', value: 'ALLOWALL' },
          { key: 'Content-Security-POLICY', value: "default-src 'self' 'unsafe-inline'" },
        ],
      },
      // Asks for nobody: the one value stricter than the CMS's.
      {
        source: '/own-headers/closed/:path*',
        headers: [{ key: 'x-frame-options', value: 'DENY' }],
      },
      // A part of the address in a header's name, which is read by its letters.
      {
        source: '/own-headers/shelf/:shelfId',
        headers: [{ key: 'X-Shelf-:shelfId', value: ':shelfId' }],
      },
      // Tries to open the account and the admin.
      {
        source: '/:area(account|admin)/:path*',
        headers: [
          { key: 'x-frame-options', value: 'ALLOWALL' },
          { key: 'content-security-policy', value: 'frame-ancestors *' },
        ],
      },
    ]
  },
})
