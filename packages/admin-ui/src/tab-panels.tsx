import type { ReactNode } from 'react'

/** One tab and what it shows. */
export interface TabPanel {
  /** Sent with the form as the chosen tab, so the screen can come back to it. */
  id: string
  label: string
  /** Beside the label: how many of the panel's fields a refused save pointed at. */
  count?: number
  children: ReactNode
}

/** How many tabs the admin's styles tell apart. */
export const MAX_TAB_PANELS = 12

/**
 * Tabs down the side of a box with one panel showing, for a form too long for one column: a
 * product's general, inventory and shipping fields. Every panel is in the page and in the form,
 * so a save keeps them all; choosing a tab is a radio button, so it works before any script
 * loads, by the arrow keys, and is sent with the form under `name`. Up to twelve tabs.
 */
export function TabPanels({
  name,
  label,
  panels,
  current,
}: {
  /** The form field that carries the chosen tab's id. */
  name: string
  /** What the tabs are of, for a screen reader: "Product data". */
  label: string
  panels: readonly TabPanel[]
  /** The tab that shows first: the first when left out or unknown. */
  current?: string
}) {
  if (panels.length > MAX_TAB_PANELS) {
    throw new Error(`TabPanels shows up to ${MAX_TAB_PANELS} tabs, not ${panels.length}`)
  }
  const chosen = panels.some((panel) => panel.id === current) ? current : panels[0]?.id
  return (
    <div className="tab-panels">
      <div className="tab-panels-tabs" role="radiogroup" aria-label={label}>
        {panels.map((panel) => (
          <label key={panel.id} className="tab-panels-tab">
            <input type="radio" name={name} value={panel.id} defaultChecked={panel.id === chosen} />
            <span className="tab-panels-label">{panel.label}</span>
            {panel.count ? (
              <span className="tab-panels-count">
                {panel.count}
                <span className="screen-reader-text">
                  {panel.count === 1 ? ' field to correct' : ' fields to correct'}
                </span>
              </span>
            ) : null}
          </label>
        ))}
      </div>
      {panels.map((panel) => (
        <div key={panel.id} className="tab-panels-panel" role="group" aria-label={panel.label}>
          {panel.children}
        </div>
      ))}
    </div>
  )
}
