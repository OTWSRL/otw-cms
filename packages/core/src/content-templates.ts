import type { ContentTemplate, ContentView } from '@otwdesign/sdk'

const VIEWS: readonly ContentView[] = ['single', 'archive', 'term']
const DEFAULT_PRIORITY = 10

/** A registered template as the site's pages use it: whose it is, and all it gave. */
export interface StoredTemplate {
  pluginId: string
  template: ContentTemplate<unknown>
}

type Component = ContentTemplate<unknown>['component']

/**
 * Plugins' templates for their types' and taxonomies' pages. One per view and name wins: the
 * highest priority, and of equals the last registered, as the last `template_include` filter's
 * choice stands in WordPress.
 */
export class TemplateStore {
  readonly #templates = new Map<string, StoredTemplate & { priority: number }>()
  readonly #assertOpen: (what: string) => void

  constructor(assertOpen: (what: string) => void) {
    this.#assertOpen = assertOpen
  }

  register(pluginId: string, template: ContentTemplate<unknown>): void {
    this.#assertOpen(`template for "${String(template?.for)}"`)
    if (!VIEWS.includes(template.view)) {
      throw new Error(
        `Plugin "${pluginId}" gave a template an unknown view "${String(template.view)}"`,
      )
    }
    if (typeof template.for !== 'string' || typeof template.component !== 'function') {
      throw new Error(`Plugin "${pluginId}"'s template needs what it's for and a component`)
    }
    for (const part of ['load', 'metadata', 'tags'] as const) {
      if (template[part] !== undefined && typeof template[part] !== 'function') {
        throw new Error(`Plugin "${pluginId}"'s template has a ${part} that isn’t a function`)
      }
    }
    const priority = template.priority ?? DEFAULT_PRIORITY
    if (!Number.isFinite(priority)) throw new Error(`Template priority must be a finite number`)
    const key = `${template.view}:${template.for}`
    const current = this.#templates.get(key)
    if (!current || priority >= current.priority) {
      this.#templates.set(key, { pluginId, template, priority })
    }
  }

  get(view: ContentView, name: string): Component | undefined {
    return this.#templates.get(`${view}:${name}`)?.template.component
  }

  /** The winning template with everything it registered, for the page's data, head and tags. */
  stored(view: ContentView, name: string): StoredTemplate | undefined {
    return this.#templates.get(`${view}:${name}`)
  }
}
