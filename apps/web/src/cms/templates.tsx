import type { SiteTemplates } from '@otwdesign/next'
import { AccountTemplate } from '@otwdesign/next/site'

/**
 * The site's own templates, as a theme's: the account pages are the CMS's, under a line of the
 * site's. `cms generate` adds this file to the site's module.
 */
const templates: SiteTemplates = {
  account: (props) => (
    <div className="site-account">
      <p className="site-account-kicker">Members’ area</p>
      <AccountTemplate {...props} />
    </div>
  ),
  // A plugin's page shown the site's way, with the data the plugin loaded.
  pages: {
    'library.hours': ({ data }) => (
      <p className="site-hours">
        Open from {data.opens} until {data.closes}
      </p>
    ),
  },
  // A part of a plugin's page replaced on its own.
  parts: {
    'library.book.author': ({ author }) => <p className="site-author">Written by {author}</p>,
  },
}

export default templates
