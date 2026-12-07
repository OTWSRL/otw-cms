import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PickerField, type PickerOption } from '../src'

// React's act() wants this flag in a non-React-test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const DESK: PickerOption = { value: 'p1', label: 'Walnut desk', hint: 'SKU WD-1' }
const CHAIR: PickerOption = { value: 'p2', label: 'Oak chair' }
const LAMP: PickerOption = { value: 'p3', label: 'Desk lamp', hint: 'Draft' }
const SEARCH = '/api/p/shop/options'
const WAIT = 250

interface Asked {
  url: string
  init: RequestInit
  answer(body: unknown, status?: number): Promise<void>
  fail(error: Error): Promise<void>
}

let root: Root
let container: HTMLElement
let asked: Asked[]
let logged: ReturnType<typeof vi.spyOn>
/** Whether a search that is called off still answers: a browser's doesn't, a slow reader's can. */
let answersAnyway: boolean

beforeEach(() => {
  vi.useFakeTimers()
  asked = []
  answersAnyway = false
  // Each search waits to be answered by the test, so answers can arrive late or out of turn.
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        if (!answersAnyway) reject(new DOMException('The search was called off', 'AbortError'))
      })
      asked.push({
        url,
        init,
        answer: (body, status = 200) =>
          act(async () => {
            resolve(new Response(JSON.stringify(body), { status }))
            await vi.advanceTimersByTimeAsync(0)
          }),
        fail: (error) =>
          act(async () => {
            reject(error)
            await vi.advanceTimersByTimeAsync(0)
          }),
      })
    })
  })
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const field = (chosen: readonly PickerOption[] = [], more: { typedName?: string } = {}) => (
  <form>
    <label htmlFor="products">Products</label>
    <PickerField id="products" name="products" chosen={chosen} searchUrl={SEARCH} {...more} />
  </form>
)
const render = (chosen: readonly PickerOption[] = [], more: { typedName?: string } = {}) =>
  act(() => root.render(field(chosen, more)))

const box = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!
const list = () => container.querySelector<HTMLElement>('[role="listbox"]')!
const offered = () =>
  [...container.querySelectorAll<HTMLElement>('[role="option"]')].map((each) => each.textContent)
const active = () => {
  const id = box().getAttribute('aria-activedescendant')
  return id ? document.getElementById(id)!.textContent : null
}
const status = () => container.querySelector('[role="status"]')!.textContent
const ticks = () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
/** What the form would send. */
const sent = () =>
  [...new FormData(container.querySelector('form')!).entries()].map(([name, value]) => [
    name,
    String(value),
  ])

/** Types into the search box, and lets the wait before a search pass. */
async function type(text: string, wait = WAIT) {
  await act(async () => {
    box().focus()
    // As a keyboard does: past React's own note of the value, which would hide the change.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(wait)
  })
}
const press = (key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => void box().dispatchEvent(event))
  return event
}
const click = (text: string) => {
  const option = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((each) =>
    each.textContent.includes(text),
  )!
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  act(() => {
    option.dispatchEvent(down)
    option.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  return down
}

describe('a picker as the page is made, before any script', () => {
  it('lists what is chosen as ticked boxes the form sends, and a box to search in', () => {
    const html = renderToStaticMarkup(field([DESK, CHAIR], { typedName: 'products_typed' }))
    const page = document.createElement('div')
    page.innerHTML = html
    const boxes = [...page.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(boxes.map((each) => [each.name, each.value, each.checked])).toEqual([
      ['products', 'p1', true],
      ['products', 'p2', true],
    ])
    expect(boxes.map((each) => each.closest('label')!.textContent.trim())).toEqual([
      'Walnut desk SKU WD-1',
      'Oak chair',
    ])
    const search = page.querySelector<HTMLInputElement>('input[role="combobox"]')!
    expect(search.id).toBe('products')
    expect(search.name).toBe('products_typed')
    expect(search.getAttribute('autocomplete')).toBe('off')
    expect(search.getAttribute('aria-expanded')).toBe('false')
    expect(search.getAttribute('aria-autocomplete')).toBe('list')
    expect(page.querySelector('[role="listbox"]')!.id).toBe(search.getAttribute('aria-controls'))
    expect(page.querySelector('[role="listbox"]')!.hasAttribute('hidden')).toBe(true)
  })

  it('sends nothing for the search box unless the screen names it', () => {
    const page = document.createElement('div')
    page.innerHTML = renderToStaticMarkup(field([DESK]))
    expect(page.querySelector('input[role="combobox"]')!.hasAttribute('name')).toBe(false)
    // Nothing chosen: no empty list for a screen reader to announce.
    page.innerHTML = renderToStaticMarkup(field([]))
    expect(page.querySelector('ul.picker-field-chosen')).toBeNull()
  })
})

describe('searching', () => {
  it('asks the screen’s address for what was typed, once the typing pauses', async () => {
    await render()
    await type('wal', 100)
    expect(asked).toEqual([])
    await type('walnut d')
    expect(asked).toHaveLength(1)
    expect(asked[0]!.url).toBe(`${SEARCH}?q=walnut%20d`)
    expect(asked[0]!.init.credentials).toBe('same-origin')
    expect(status()).toBe('Searching…')
    await asked[0]!.answer({ options: [DESK, LAMP] })
    expect(offered()).toEqual(['Walnut desk SKU WD-1', 'Desk lamp Draft'])
    expect(box().getAttribute('aria-expanded')).toBe('true')
    expect(list().hasAttribute('hidden')).toBe(false)
    expect(status()).toBe('2 results')
    // The first is ready to be taken with Enter.
    expect(active()).toBe('Walnut desk SKU WD-1')
  })

  it('adds what was typed to an address that already asks something', async () => {
    await act(() =>
      root.render(<PickerField id="p" name="p" chosen={[]} searchUrl="/find?type=product&x=a b" />),
    )
    await type('é&=?')
    expect(asked[0]!.url).toBe('/find?type=product&x=a b&q=%C3%A9%26%3D%3F')
  })

  it('asks nothing for an empty box, and for no more than a hundred characters', async () => {
    await render()
    await type('   ')
    expect(asked).toEqual([])
    expect(status()).toBe('')
    await type('x'.repeat(300))
    expect(new URL(asked[0]!.url, 'http://site.example').searchParams.get('q')).toHaveLength(100)
  })

  it('says so when nothing is found', async () => {
    await render()
    await type('zzz')
    await asked[0]!.answer({ options: [] })
    expect(offered()).toEqual([])
    expect(box().getAttribute('aria-expanded')).toBe('false')
    expect(status()).toBe('Nothing found.')
  })

  it('leaves out what is already ticked, and says when that is all there was', async () => {
    await render([DESK])
    await type('desk')
    await asked[0]!.answer({ options: [DESK, LAMP] })
    expect(offered()).toEqual(['Desk lamp Draft'])
    expect(status()).toBe('1 result')
    await type('walnut')
    await asked[1]!.answer({ options: [DESK] })
    expect(offered()).toEqual([])
    expect(status()).toBe('Already chosen.')
  })

  it('drops an answer to a question that was typed over', async () => {
    await render()
    await type('wal')
    await type('oak')
    expect(asked).toHaveLength(2)
    // The first search was called off as the second was typed.
    expect(asked[0]!.init.signal!.aborted).toBe(true)
    await asked[1]!.answer({ options: [CHAIR] })
    await asked[0]!.answer({ options: [DESK] })
    expect(offered()).toEqual(['Oak chair'])
    expect(logged).not.toHaveBeenCalled()
  })

  it('drops it too when the answer arrives all the same', async () => {
    answersAnyway = true
    await render()
    await type('wal')
    await type('oak')
    await asked[1]!.answer({ options: [CHAIR] })
    await asked[0]!.answer({ options: [DESK, LAMP] })
    expect(offered()).toEqual(['Oak chair'])
    expect(status()).toBe('1 result')
  })

  it('starts each new list of answers at its first', async () => {
    await render()
    await type('desk')
    await asked[0]!.answer({ options: [DESK, LAMP, CHAIR] })
    press('ArrowDown')
    press('ArrowDown')
    expect(active()).toBe('Oak chair')
    await type('lamp')
    await asked[1]!.answer({ options: [LAMP] })
    expect(active()).toBe('Desk lamp Draft')
    press('Enter')
    expect(sent()).toEqual([['products', 'p3']])
  })

  it('says the search didn’t work, and logs why, when the answer isn’t one', async () => {
    await render()
    for (const [answer, why] of [
      [() => asked.at(-1)!.answer({ error: 'no' }, 403), /403/],
      [() => asked.at(-1)!.fail(new TypeError('Failed to fetch')), /Failed to fetch/],
      [() => asked.at(-1)!.answer({ options: 'none' }), /options/],
      [() => asked.at(-1)!.answer(null), /options/],
    ] as const) {
      logged.mockClear()
      await type(`desk ${asked.length}`)
      await answer()
      expect(status()).toBe('The search didn’t work. Try again.')
      expect(offered()).toEqual([])
      expect(String(logged.mock.calls[0]?.[1])).toMatch(why)
    }
  })

  it('offers only what is an option, twenty at most, and writes it as text', async () => {
    await render()
    await type('desk')
    const many = Array.from({ length: 30 }, (_, n) => ({ value: `v${n}`, label: `Desk ${n}` }))
    await asked[0]!.answer({
      options: [
        { value: 'x1', label: '<img src=x onerror=alert(1)>', hint: '<b>bold</b>' },
        { value: '', label: 'No value' },
        { value: 'x2', label: '' },
        { value: 7, label: 'A number' },
        { label: 'Nothing to send' },
        null,
        'text',
        { value: 'x3', label: 'Hint of another kind', hint: 9 },
        ...many,
      ],
    })
    expect(offered()).toHaveLength(20)
    expect(offered().slice(0, 3)).toEqual([
      '<img src=x onerror=alert(1)> <b>bold</b>',
      'Hint of another kind',
      'Desk 0',
    ])
    expect(container.querySelector('[role="option"] img, [role="option"] b')).toBeNull()
  })
})

describe('choosing', () => {
  it('adds the option taken with Enter as a ticked box, and clears the search', async () => {
    await render([CHAIR])
    await type('desk')
    await asked[0]!.answer({ options: [DESK, LAMP] })
    const enter = press('Enter')
    // The form isn't sent by the Enter that chose.
    expect(enter.defaultPrevented).toBe(true)
    expect(sent()).toEqual([
      ['products', 'p2'],
      ['products', 'p1'],
    ])
    expect(ticks().at(-1)!.closest('label')!.textContent.trim()).toBe('Walnut desk SKU WD-1')
    expect(box().value).toBe('')
    expect(offered()).toEqual([])
    expect(box().getAttribute('aria-expanded')).toBe('false')
    expect(box().hasAttribute('aria-activedescendant')).toBe(false)
    expect(status()).toBe('Walnut desk added.')
    expect(document.activeElement).toBe(box())
  })

  it('moves through the options with the arrow keys, round the ends', async () => {
    await render()
    await type('desk')
    await asked[0]!.answer({ options: [DESK, LAMP, CHAIR] })
    expect(press('ArrowDown').defaultPrevented).toBe(true)
    expect(active()).toBe('Desk lamp Draft')
    expect(container.querySelector('[role="option"][aria-selected="true"]')!.textContent).toBe(
      'Desk lamp Draft',
    )
    press('ArrowDown')
    press('ArrowDown')
    expect(active()).toBe('Walnut desk SKU WD-1')
    press('ArrowUp')
    expect(active()).toBe('Oak chair')
    press('Enter')
    expect(sent()).toEqual([['products', 'p2']])
  })

  it('adds the option that is clicked, and keeps the search box in hand', async () => {
    await render()
    await type('desk')
    await asked[0]!.answer({ options: [DESK, LAMP] })
    // Pressing on an option doesn't take the box's focus, which would close the list first.
    expect(click('Desk lamp').defaultPrevented).toBe(true)
    expect(sent()).toEqual([['products', 'p3']])
    expect(document.activeElement).toBe(box())
  })

  it('closes the list with Escape, and when the box is left', async () => {
    await render()
    await type('desk')
    await asked[0]!.answer({ options: [DESK] })
    press('Escape')
    expect(box().getAttribute('aria-expanded')).toBe('false')
    expect(list().hasAttribute('hidden')).toBe(true)
    // The arrow brings the same answers back.
    press('ArrowDown')
    expect(box().getAttribute('aria-expanded')).toBe('true')
    act(() => box().blur())
    expect(box().getAttribute('aria-expanded')).toBe('false')
    // Nothing was chosen by any of it.
    expect(sent()).toEqual([])
  })

  it('doesn’t send the form on Enter while something is typed', async () => {
    await render([], { typedName: 'products_typed' })
    // Nothing typed: Enter is the form's.
    expect(press('Enter').defaultPrevented).toBe(false)
    await type('desk', 50)
    // Typed, and the answers not here yet.
    expect(press('Enter').defaultPrevented).toBe(true)
    expect(sent()).toEqual([['products_typed', 'desk']])
  })

  it('ticks a box again when what it holds is chosen again', async () => {
    await render([DESK])
    act(() => ticks()[0]!.click())
    expect(sent()).toEqual([])
    await type('walnut')
    // Unticked, it can be found again.
    await asked[0]!.answer({ options: [DESK] })
    expect(offered()).toEqual(['Walnut desk SKU WD-1'])
    press('Enter')
    expect(ticks()).toHaveLength(1)
    expect(sent()).toEqual([['products', 'p1']])
  })

  it('stops what it started when the screen goes', async () => {
    await render()
    await type('desk')
    act(() => root.render(<p>Another screen</p>))
    expect(asked[0]!.init.signal!.aborted).toBe(true)
    expect(logged).not.toHaveBeenCalled()
  })
})
