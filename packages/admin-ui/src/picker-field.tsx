'use client'

import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'

/** Something a `PickerField` can choose: what the form sends for it, and what a person reads. */
export interface PickerOption {
  /** What the form sends for it: an id. */
  value: string
  /** What a person reads: a product's name. */
  label: string
  /** Beside the label, to tell two alike apart: a SKU, "Draft". */
  hint?: string
}

/** How long the typing pauses before the screen is asked. */
const WAIT_MS = 200
/** How many options are offered at once: more than that, and the search wants another word. */
const MOST = 20
/** The longest text a search is asked with. */
const LONGEST = 100

/** The options in a search's answer; what isn't an option is left out. */
function optionsOf(answer: unknown): PickerOption[] {
  const list = (answer as { options?: unknown } | null)?.options
  if (!Array.isArray(list)) throw new Error('The search’s answer has no list of options')
  return (list as unknown[]).flatMap((each): PickerOption[] => {
    if (typeof each !== 'object' || each === null) return []
    const { value, label, hint } = each as Record<string, unknown>
    if (typeof value !== 'string' || value === '') return []
    if (typeof label !== 'string' || label.trim() === '') return []
    return [{ value, label, ...(typeof hint === 'string' && hint !== '' ? { hint } : {}) }]
  })
}

/**
 * A field that chooses several things out of too many to list: a coupon's products, a page's
 * authors. What is chosen is a ticked box each, sent under `name` like any other, so the
 * form's handler reads `form.getAll(name)` and taking one away is unticking it, with or
 * without scripts. Beneath them a box to search in: what is typed is looked up at
 * `searchUrl`, and an option taken (Enter, or a click) becomes another ticked box.
 *
 * `searchUrl` is a route of the screen's own, which checks who is asking: it is called with
 * `q`, what was typed (100 characters at most), and answers
 * `{ "options": [{ "value", "label", "hint"? }] }`. The first twenty are offered.
 */
export function PickerField({
  id,
  name,
  chosen,
  searchUrl,
  typedName,
  placeholder,
  describedBy,
  invalid,
}: {
  /** The search box's id, for the field's label. */
  id: string
  /** What each chosen option's `value` is sent under. */
  name: string
  /** What is chosen as the page is made. */
  chosen: readonly PickerOption[]
  /** Where options are looked for, on this site: `q` is added to it. */
  searchUrl: string
  /**
   * A name for the search box itself. Left out, what is typed in it is never sent. With it,
   * text left in the box travels with the form: for a screen that also reads what was typed
   * by hand, such as a SKU, which works before any script loads.
   */
  typedName?: string
  placeholder?: string
  /** The id of the text that describes the field, or says what's wrong with it. */
  describedBy?: string
  /** The field has a problem: styled and announced as one. */
  invalid?: boolean
}) {
  const [list, setList] = useState<readonly PickerOption[]>(chosen)
  const [options, setOptions] = useState<readonly PickerOption[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [status, setStatus] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLInputElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const asking = useRef<AbortController | null>(null)
  const listId = `${useId()}-options`
  const optionId = (index: number) => `${listId}-${index}`
  const shown = open && options.length > 0

  /** Calls off the search that is waiting or on its way. */
  const stop = () => {
    window.clearTimeout(timer.current)
    asking.current?.abort()
    asking.current = null
  }
  useEffect(() => stop, [])

  // The option the keyboard is on: kept in sight when the answers are longer than their box.
  const activeId = shown ? optionId(active) : undefined
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId])

  /** The boxes as they are now: a box is the form's own, and may have been unticked. */
  const boxes = () => [
    ...(root.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? []),
  ]

  const ask = async (typed: string) => {
    const control = new AbortController()
    asking.current = control
    setStatus('Searching…')
    try {
      const response = await fetch(
        `${searchUrl}${searchUrl.includes('?') ? '&' : '?'}q=${encodeURIComponent(typed)}`,
        {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          signal: control.signal,
        },
      )
      if (!response.ok) throw new Error(`The search answered ${response.status}`)
      const found = optionsOf(await response.json())
      // Typed over while it was on its way: the later search has the say.
      if (control.signal.aborted) return
      const ticked = new Set(
        boxes()
          .filter((each) => each.checked)
          .map((each) => each.value),
      )
      const fresh = found.filter((option) => !ticked.has(option.value)).slice(0, MOST)
      setOptions(fresh)
      setActive(0)
      setOpen(fresh.length > 0)
      if (fresh.length > 0) setStatus(fresh.length === 1 ? '1 result' : `${fresh.length} results`)
      else setStatus(found.length > 0 ? 'Already chosen.' : 'Nothing found.')
    } catch (error) {
      if (control.signal.aborted) return
      console.error('PickerField: the search failed.', error)
      setOptions([])
      setOpen(false)
      setStatus('The search didn’t work. Try again.')
    }
  }

  const typed = (event: ChangeEvent<HTMLInputElement>) => {
    stop()
    setOptions([])
    setOpen(false)
    const text = event.currentTarget.value.trim().slice(0, LONGEST)
    if (text === '') {
      setStatus('')
      return
    }
    timer.current = window.setTimeout(() => void ask(text), WAIT_MS)
  }

  const take = (option: PickerOption) => {
    stop()
    // Chosen before and unticked since: its own box is ticked again.
    const had = boxes().find((each) => each.value === option.value)
    if (had) had.checked = true
    else setList([...list, option])
    if (box.current) box.current.value = ''
    setOptions([])
    setOpen(false)
    setActive(0)
    setStatus(`${option.label} added.`)
  }

  const keyed = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (options.length === 0) return
      event.preventDefault()
      // Closed with answers still in hand: the arrow shows them again.
      if (!shown) return setOpen(true)
      const step = event.key === 'ArrowDown' ? 1 : -1
      return setActive((active + step + options.length) % options.length)
    }
    if (event.key === 'Enter') {
      const option = shown ? options[active] : undefined
      // With something typed, Enter is the search's: it never sends a half-filled form.
      if (option || event.currentTarget.value.trim() !== '') event.preventDefault()
      if (option) take(option)
      return
    }
    if (event.key === 'Escape' && shown) {
      event.preventDefault()
      setOpen(false)
    }
  }

  return (
    <div className="picker-field" ref={root}>
      {list.length > 0 ? (
        <ul className="picker-field-chosen">
          {list.map((option) => (
            <li key={option.value}>
              <label>
                <input type="checkbox" name={name} value={option.value} defaultChecked />{' '}
                <span className="picker-field-label">{option.label}</span>
                {option.hint ? (
                  <>
                    {' '}
                    <span className="picker-field-hint">{option.hint}</span>
                  </>
                ) : null}
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="picker-field-search">
        <input
          type="text"
          role="combobox"
          id={id}
          name={typedName}
          ref={box}
          className="regular-text"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          aria-autocomplete="list"
          aria-expanded={shown}
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          onChange={typed}
          onKeyDown={keyed}
          onBlur={() => setOpen(false)}
        />
        <ul role="listbox" id={listId} aria-label="Found" hidden={!shown}>
          {options.map((option, index) => (
            <li
              key={option.value}
              role="option"
              id={optionId(index)}
              aria-selected={index === active}
              // Pressing on an option must not take the box's focus: leaving the box closes the list.
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setActive(index)}
              onClick={() => take(option)}
            >
              <span className="picker-field-label">{option.label}</span>
              {option.hint ? (
                <>
                  {' '}
                  <span className="picker-field-hint">{option.hint}</span>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      <p className="picker-field-status" role="status">
        {status}
      </p>
    </div>
  )
}
