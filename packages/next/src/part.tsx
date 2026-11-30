import type { Parts } from '@otwdesign/sdk'
import type { ReactNode } from 'react'
import { siteTemplatesIfAny } from './site-registry'

type PartComponent<K extends keyof Parts> = (props: Parts[K]) => ReactNode | Promise<ReactNode>

/**
 * A piece of a plugin's page that a site may replace: the site's own component for it, from
 * `parts` in its `src/cms/templates.tsx`, or the plugin's `fallback`. The plugin passes its
 * default where it renders the part, so nothing is registered and the default's code is loaded
 * only with the pages that use it. Declare the part's props in `Parts`.
 *
 * Import it from `@otwdesign/next/part`, which loads nothing else of the site's, so a plugin's
 * page can be rendered in a test: where no site is registered, the part is the plugin's own.
 */
export async function Part<K extends keyof Parts>({
  name,
  props,
  fallback,
}: {
  name: K
  props: Parts[K]
  fallback: PartComponent<K>
}) {
  const own = (await siteTemplatesIfAny())?.parts?.[name] as PartComponent<K> | undefined
  // Generic over K, so JSX can't check the props; the signature above already did.
  const Shown = (own ?? fallback) as (props: object) => ReactNode | Promise<ReactNode>
  return <Shown {...(props as object)} />
}
