// The phone app's sheets in WebKit at iPhone size: the note menu (⋯ or a long press) and the
// project picker rise from below and stop where they settle, never above it, and their dialog never
// scrolls. Run through tools/phone/run.sh, which starts a test hub and hands its address over.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'

import { devices, webkit } from 'playwright-core'

const HUB = process.env.PHONE_HUB
const TOKEN = process.env.PHONE_TOKEN
if (!HUB || !TOKEN) throw new Error('run this through tools/phone/run.sh')

const note = (id, text, name) => ({
  id,
  status: 'open',
  by: 'you',
  created: '2026-10-10T01:00:00.000Z',
  updated: '2026-10-10T01:00:00.000Z',
  origin: 'office',
  project: { key: `github.com/me/${name}`, name, path: `/home/me/${name}` },
  context: {},
  sentAt: null,
  deleted: false,
  text,
  extra: [],
})

let browser
let page

before(async () => {
  const notes = [
    note('01JA7K2M3Q9X4ZB6C8D0EFGH0A', 'Check the retry on a refused push', 'ostrakon'),
    note('01JA7K2M3Q9X4ZB6C8D0EFGH0B', 'Ask about the release date', 'ostrakon'),
    note('01JA7K2M3Q9X4ZB6C8D0EFGH0C', 'Rename the band setting', 'pane'),
    // A long one, older than the rest so its group comes last.
    {
      ...note('01JA7K2M3Q9X4ZB6C8D0EFGH0D', Array.from({ length: 40 }, (_, at) => `Line ${at + 1} of a long note.`).join('\n'), 'long'),
      updated: '2026-10-09T01:00:00.000Z',
    },
    // Enough more for the page to scroll behind a sheet.
    ...Array.from({ length: 30 }, (_, at) => note(`01JA7K2M3Q9X4ZB6C8D0EFGH${String(10 + at)}`, `Older note ${at + 1}`, 'later')),
  ]
  const pushed = await fetch(`${HUB}/api/notes`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ notes }),
  })
  assert.equal(pushed.status, 200, await pushed.text())
  browser = await webkit.launch()
  page = await pageWith(devices['iPhone 15'])
})

// A page signed in to the test hub, in a browser context made with `options`.
const pageWith = async options => {
  const context = await browser.newContext({ ...options, serviceWorkers: 'block' })
  await context.addInitScript(token => localStorage.setItem('sp.token', JSON.stringify(token)), TOKEN)
  return context.newPage()
}

// A fresh page for each test: one that fails with a sheet still up leaves nothing behind.
beforeEach(async () => {
  await page.goto(HUB)
  await page.locator('li.note').first().waitFor()
})

after(() => browser?.close())

// Leeway for rounding and an ease that lands a pixel or so off before it ends.
const SLACK_PX = 2
// Frames watched from the one the dialog opens on: a second at 60 frames a second, which the rise
// (RISE_S in app.js) is well inside.
const FRAMES = 60

// Watches `dialog` every frame from when it opens: its scroll offset and its panel's top. The
// panel rises from below and comes to rest: it never shows in place first and then drops, never
// goes past its rest, and the dialog itself never scrolls.
const watchRise = async (dialog, open) => {
  await page.evaluate(
    ([selector, count]) => {
      const box = document.querySelector(selector)
      const panel = box.querySelector('.panel')
      window.frames_ = []
      const sample = () => {
        if (box.open)
          window.frames_.push({
            scroll: box.scrollTop,
            top: Math.round(panel.getBoundingClientRect().top),
            opacity: Number(getComputedStyle(panel).opacity) * Number(getComputedStyle(box).opacity),
          })
        if (window.frames_.length < count) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    },
    [dialog, FRAMES],
  )
  await open()
  await page.waitForFunction(count => window.frames_.length >= count, FRAMES)
  const frames = await page.evaluate(() => window.frames_)
  const tops = frames.map(frame => frame.top).join(' ')
  if (process.env.PHONE_DEBUG) console.log(dialog, tops)
  const rest = frames.at(-1).top
  assert.ok(rest > 0 && rest < page.viewportSize().height, `${dialog}'s panel came to rest off screen, at ${rest}px`)
  assert.equal(frames.at(-1).opacity, 1, `${dialog}'s panel came to rest see-through`)
  assert.deepEqual(
    frames.filter(frame => frame.scroll !== 0),
    [],
    `${dialog} scrolled while opening`,
  )
  const drops = frames.slice(1).filter((frame, at) => frame.top > frames[at].top + SLACK_PX)
  assert.deepEqual(drops, [], `${dialog}'s panel moved down while rising; its top each frame: ${tops}`)
  const past = frames.filter(frame => frame.top < rest - SLACK_PX)
  assert.deepEqual(past, [], `${dialog}'s panel went above where it came to rest (${rest}px); its top each frame: ${tops}`)
}

test('the menu rises into place from ⋯', async () => {
  await watchRise('#sheet', () => page.locator('li.note .more').first().tap())
})

test('the menu rises into place from a tap on a note', async () => {
  await watchRise('#sheet', () => page.locator('li.note .text').nth(1).tap())
})

const editorOpen = (on = page) => on.waitForFunction(() => document.getElementById('editor').open)
const editorShut = (on = page) => on.waitForFunction(() => !document.getElementById('editor').open)

// Holds a finger on `target` past HOLD_MS (app.js), then lifts it.
const hold = async (on, target) => {
  const box = await target.boundingBox()
  await on.mouse.move(box.x + box.width / 3, box.y + box.height / 2)
  await on.mouse.down()
  await on.locator('li.note.held').waitFor()
  await on.waitForTimeout(100)
  await on.mouse.up()
}

test('holding a note edits it, once lifted', async () => {
  const row = page.locator('li.note').nth(1)
  const box = await row.locator('.text').boundingBox()
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2)
  await page.mouse.down()
  await page.locator('li.note.held').waitFor()
  assert.equal(await page.evaluate(() => document.getElementById('sheet').open), false, 'holding opened the menu')
  await page.mouse.up()
  await editorOpen()
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'editor-text', "the field doesn't have focus")
  assert.equal(await page.evaluate(() => document.getElementById('sheet').open), false, 'the lift opened the menu')
})

test('the menu shows a long note whole, scrolling, with every action in view', async () => {
  const row = page.locator('li.note[data-id="01JA7K2M3Q9X4ZB6C8D0EFGH0D"]')
  await row.scrollIntoViewIfNeeded()
  await row.locator('.more').tap()
  await sheetOpen()
  await page.waitForTimeout(400)
  assert.equal(await page.evaluate(() => document.querySelector('#sheet .quote').classList.contains('scrolls')), true, "the long note doesn't scroll")
  // Scrolled to its end, the last line shows: nothing is cut off.
  const shown = await page.evaluate(() => {
    const quote = document.querySelector('#sheet .quote')
    quote.scrollTop = quote.scrollHeight
    const text = document.getElementById('sheet-text').getBoundingClientRect()
    return text.bottom <= quote.getBoundingClientRect().bottom + 1
  })
  assert.equal(shown, true, "the long note's last line can't be scrolled into view")
  const { height } = page.viewportSize()
  for (const name of ['Edit', 'Archive']) {
    const box = await page.locator('#sheet-actions .action', { hasText: name }).boundingBox()
    assert.ok(box.y >= 0 && box.y + box.height <= height, `${name} is out of view, at ${Math.round(box.y)}px`)
  }
})

test('the File under drawer rises into place', async () => {
  // It opens from the capture form's "more" chip, shown only with more projects than fit as chips;
  // opened straight here instead.
  await watchRise('#picker', () => page.evaluate(() => openPicker({})))
  // The search takes the typing at once, even with a project already chosen.
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'picker-search')
})

const sheetOpen = () => page.waitForFunction(() => document.getElementById('sheet').open)
const sheetShut = () => page.waitForFunction(() => !document.getElementById('sheet').open)
// Which page of the sheet shows, once a turn has finished.
const pageShown = async () => {
  // Motion starts an animation a frame after it's asked for: give it that, then wait for none.
  await page.waitForTimeout(100)
  return page.waitForFunction(() => {
    const [actions, move] = ['sheet-actions', 'sheet-move'].map(id => document.getElementById(id))
    return actions.hidden !== move.hidden && document.getAnimations().length === 0 && (move.hidden ? 'actions' : 'move')
  })
}

// Watches the Move to page every frame while `turn` runs and for a moment after: its left edge,
// and the sheet's scroll offsets. It slides one way only (`way`: -1 left, coming in; 1 right,
// going back), and nothing in the sheet scrolls.
const watchTurn = async (turn, way) => {
  await page.evaluate(count => {
    const move = document.getElementById('sheet-move')
    const boxes = ['#sheet', '#sheet .panel', '#sheet .group', '#sheet .pages'].map(selector => document.querySelector(selector))
    window.frames_ = []
    const sample = () => {
      window.frames_.push({
        left: move.hidden ? null : Math.round(move.getBoundingClientRect().left),
        scroll: boxes.reduce((sum, box) => sum + box.scrollTop + box.scrollLeft, 0),
      })
      if (window.frames_.length < count) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }, FRAMES)
  await turn()
  await page.waitForFunction(count => window.frames_.length >= count, FRAMES)
  const frames = await page.evaluate(() => window.frames_)
  const lefts = frames.map(frame => frame.left)
  if (process.env.PHONE_DEBUG) console.log('turn', lefts.join(' '))
  assert.deepEqual(
    frames.filter(frame => frame.scroll !== 0),
    [],
    'the sheet scrolled while turning a page',
  )
  const shown = lefts.filter(left => left !== null)
  const backwards = shown.slice(1).filter((left, at) => (left - shown[at]) * way < -SLACK_PX)
  assert.deepEqual(backwards, [], `the Move to page slid the wrong way; its left edge each frame: ${lefts.join(' ')}`)
}

const openMovePage = async (note = page.locator('li.note').first()) => {
  await note.locator('.more').tap()
  await sheetOpen()
  await watchTurn(() => page.locator('#sheet-actions .action', { hasText: 'Move to project' }).tap(), -1)
  assert.equal(await pageShown().then(handle => handle.jsonValue()), 'move')
}

test('Move to project turns to a page of the menu, and Back turns back', async () => {
  await openMovePage()
  assert.equal(await page.evaluate(() => document.getElementById('picker').open), false, 'the picker opened as a second dialog')
  assert.ok((await page.locator('#sheet-move .pick').count()) >= 3, 'the Move to page has no projects')
  // The search takes the typing at once, though the note already has a project.
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'picker-search')
  const { width } = page.viewportSize()
  const left = (await page.locator('#sheet-move').boundingBox()).x
  assert.ok(left >= 0 && left < width / 4, `the Move to page came to rest at ${left}px`)
  await watchTurn(() => page.locator('#sheet-back').tap(), 1)
  assert.equal(await pageShown().then(handle => handle.jsonValue()), 'actions')
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.key), 'Move to project')
})

test('Escape on Move to goes back a page, then closes', async () => {
  await openMovePage()
  await page.keyboard.press('Escape')
  assert.equal(await pageShown().then(handle => handle.jsonValue()), 'actions')
  assert.equal(await page.evaluate(() => document.getElementById('sheet').open), true, 'Escape closed the sheet from Move to')
  await page.keyboard.press('Escape')
  await sheetShut()
})

// A finger's drag across the Move to page, from a third of the way in: `dx` to the right over `ms`.
const dragRight = async (dx, ms) => {
  const box = await page.locator('#sheet-move').boundingBox()
  const [x, y] = [box.x + box.width / 3, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  const steps = Math.max(1, Math.round(ms / 16))
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(x + (dx * step) / steps, y)
    await page.waitForTimeout(ms / steps)
  }
  await page.mouse.up()
}

test('a swipe right on Move to goes back; a short one stays', async () => {
  await openMovePage()
  await dragRight(40, 600)
  assert.equal(await pageShown().then(handle => handle.jsonValue()), 'move', 'a short slow swipe went back')
  await watchTurn(() => dragRight(160, 200), 1)
  assert.equal(await pageShown().then(handle => handle.jsonValue()), 'actions', "a long swipe didn't go back")
  assert.equal(await page.evaluate(() => document.getElementById('sheet').open), true)
})

test('the menu shows again after Move to', async () => {
  await openMovePage()
  await page.locator('#sheet-cancel').tap()
  await sheetShut()
  await watchRise('#sheet', () => page.locator('li.note .more').first().tap())
  assert.equal(await pageShown().then(handle => handle.jsonValue()), 'actions')
})

// The page under a sheet or drawer stays where it is when you scroll on the scrim. Mobile WebKit
// can't be scrolled from a test, so this one is desktop WebKit at the same size, with a wheel.
test('the page stays put behind the menu', async t => {
  const { viewport } = devices['iPhone 15']
  const wheeled = await pageWith({ viewport })
  t.after(() => wheeled.context().close())
  await wheeled.goto(HUB)
  await wheeled.locator('li.note').first().waitFor()
  const scrollOnScrim = async () => {
    await wheeled.mouse.move(viewport.width / 2, 20)
    await wheeled.mouse.wheel(0, 600)
    await wheeled.waitForTimeout(300)
    return wheeled.evaluate(() => window.scrollY)
  }
  await wheeled.locator('li.note .more').first().click()
  await wheeled.waitForFunction(() => document.getElementById('sheet').open)
  assert.equal(await scrollOnScrim(), 0, 'the page scrolled behind the menu')
  await wheeled.locator('#sheet-actions .action', { hasText: 'Move to project' }).click()
  await wheeled.waitForFunction(() => !document.getElementById('sheet-move').hidden)
  assert.equal(await scrollOnScrim(), 0, 'the page scrolled behind Move to')
  await wheeled.keyboard.press('Escape')
  await wheeled.keyboard.press('Escape')
  await wheeled.waitForFunction(() => !document.getElementById('sheet').open)
  // With nothing up it does scroll: the checks above could pass on a page too short to.
  assert.ok((await scrollOnScrim()) > 0, "the page didn't scroll with nothing up")
})

// A finger's drag down from `point` ({x, y}): `dy` over `ms`.
const dragDown = async (point, dy, ms) => {
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  const steps = Math.max(1, Math.round(ms / 16))
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(point.x, point.y + (dy * step) / steps)
    await page.waitForTimeout(ms / steps)
  }
  await page.mouse.up()
}
const middleOf = async selector => {
  const box = await page.locator(selector).boundingBox()
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
const panelTop = () => page.evaluate(() => Math.round(document.querySelector('#sheet .panel').getBoundingClientRect().top))

test('a swipe down closes the menu; a short one settles back', async () => {
  await page.locator('li.note .more').first().tap()
  await sheetOpen()
  await page.waitForTimeout(400)
  const rest = await panelTop()
  await dragDown(await middleOf('#sheet .head'), 40, 600)
  await page.waitForTimeout(400)
  assert.equal(await page.evaluate(() => document.getElementById('sheet').open), true, 'a short slow swipe closed the menu')
  assert.ok(Math.abs((await panelTop()) - rest) <= SLACK_PX, `the menu didn't settle back to ${rest}px`)
  // A short pull that starts on Cancel isn't a tap on it.
  await dragDown(await middleOf('#sheet-cancel'), 40, 600)
  await page.waitForTimeout(400)
  assert.equal(await page.evaluate(() => document.getElementById('sheet').open), true, 'a pull that began on Cancel closed the menu')
  await dragDown(await middleOf('#sheet .head'), 200, 200)
  await sheetShut()
})

test('a swipe down on Move to closes the menu', async () => {
  await openMovePage()
  await dragDown(await middleOf('#sheet-move .bar h2'), 200, 200)
  await sheetShut()
  assert.equal(await page.evaluate(() => document.getElementById('picker-body').closest('dialog').id), 'picker')
})

test('the editor rises into place from a hold', async () => {
  await watchRise('#editor', () => hold(page, page.locator('li.note .text').nth(2)))
})

// iOS brings the keyboard up only for a focus in the tap itself: Edit focuses the field at once,
// not once the menu has gone.
test('Edit in the menu opens the editor with the field focused in the same tap', async () => {
  await page.locator('li.note .more').first().tap()
  await sheetOpen()
  await pageShown()
  const focused = await page.evaluate(() => {
    document.querySelector('#sheet-actions [data-key="Edit"]').click()
    return document.activeElement?.id
  })
  assert.equal(focused, 'editor-text', "Edit didn't focus the field in its own click")
  await sheetShut()
  assert.equal(await page.evaluate(() => document.getElementById('editor').open), true, 'the editor closed with the menu')
})

test('Cancel and Escape close the editor and keep the note', async () => {
  const row = page.locator('li.note').first()
  const text = await row.locator('.text').textContent()
  for (const close of [() => page.locator('#editor-cancel').tap(), () => page.keyboard.press('Escape')]) {
    await hold(page, row.locator('.text'))
    await editorOpen()
    await page.locator('#editor-text').fill('Something else')
    await close()
    await editorShut()
    assert.equal(await row.locator('.text').textContent(), text, 'closing without Save changed the note')
  }
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('more')), true, "focus isn't back on the note's ⋯")
})

// Playwright's WebKit has no keyboard, so a page that needs one gets a stand-in visualViewport,
// shrunk by a keyboard's height on cue: `showKeyboard_(px)`, then `showKeyboard_(0)` to put it away.
const KEYBOARD_PX = 320
const keyboardPage = async t => {
  const shown = await pageWith(devices['iPhone 15'])
  t.after(() => shown.context().close())
  await shown.context().addInitScript(() => {
    const view = new EventTarget()
    Object.assign(view, { offsetTop: 0, offsetLeft: 0, scale: 1, width: innerWidth, height: innerHeight })
    Object.defineProperty(window, 'visualViewport', { value: view, configurable: true })
    // The keyboard slides up as iOS's does, with a resize a frame for about a quarter second.
    window.showKeyboard_ = height =>
      new Promise(done => {
        const from = innerHeight - view.height
        let step = 0
        const next = () => {
          step += 1
          view.height = innerHeight - (from + ((height - from) * step) / 16)
          view.dispatchEvent(new Event('resize'))
          if (step < 16) requestAnimationFrame(next)
          else done()
        }
        requestAnimationFrame(next)
      })
  })
  return shown
}

// Editing a note with the keyboard up: the editor fills the screen above it, and the page under it
// never scrolls.
test('the editor fills the screen above the keyboard, and nothing scrolls', async t => {
  const edited = await keyboardPage(t)
  await edited.goto(HUB)
  await edited.locator('li.note').first().waitFor()
  // The last row (the long note's group comes last), with the list scrolled to its end.
  await edited.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  const before = await edited.evaluate(() => scrollY)
  await hold(edited, edited.locator('li.note').last().locator('.text'))
  await editorOpen(edited)
  await edited.evaluate(height => window.showKeyboard_(height), KEYBOARD_PX)
  await edited.waitForTimeout(400)
  const { bottom, top, field, focused, scroll, height } = await edited.evaluate(() => {
    const panel = document.querySelector('#editor .panel').getBoundingClientRect()
    const text = document.getElementById('editor-text').getBoundingClientRect()
    return {
      bottom: panel.bottom,
      top: panel.top,
      field: text.bottom,
      focused: document.activeElement?.id,
      scroll: scrollY,
      height: innerHeight,
    }
  })
  assert.equal(focused, 'editor-text', "the field doesn't have focus")
  assert.equal(scroll, before, 'the page scrolled under the editor')
  const want = height - KEYBOARD_PX - 8
  assert.ok(Math.abs(bottom - want) <= SLACK_PX, `the editor's bottom is at ${Math.round(bottom)}px, not just above the keyboard (${want}px)`)
  assert.ok(top >= 0 && field <= bottom, 'the field runs past the editor')
  await edited.evaluate(() => window.showKeyboard_(0))
  await edited.waitForTimeout(100)
  const rest = await edited.evaluate(() => document.querySelector('#editor .panel').getBoundingClientRect().bottom)
  assert.ok(rest > bottom + KEYBOARD_PX - 50, `the editor didn't grow back when the keyboard went (its bottom at ${Math.round(rest)}px)`)
})

// The project search takes focus as Move to and File under open, so the keyboard comes up over
// them: each fits above it, with its search and projects in view, and takes the screen back after.
test('with the keyboard up, Move to and File under fit above it', async t => {
  const shown = await keyboardPage(t)
  await shown.goto(HUB)
  await shown.locator('li.note').first().waitFor()
  const height = await shown.evaluate(() => innerHeight)
  const above = height - KEYBOARD_PX
  const boxes = async (panel, list) =>
    shown.evaluate(
      ([panel, list]) => {
        const box = selector => document.querySelector(selector).getBoundingClientRect()
        return { panel: box(panel).bottom, search: box('#picker-search').bottom, first: box(list).bottom }
      },
      [panel, list],
    )
  const check = async (name, { panel, search, first }) => {
    assert.ok(panel <= above + SLACK_PX, `${name} runs under the keyboard: its bottom at ${Math.round(panel)}px, the keyboard's top at ${above}px`)
    assert.ok(search <= above && first <= above, `${name}'s search or first project is under the keyboard`)
    // Scrolled to its end, the list's last row, unfiled, is there to tap: not cut off or covered.
    const reached = await shown.evaluate(() => {
      const scroll = document.querySelector('#picker-body .picks-scroll')
      scroll.scrollTop = scroll.scrollHeight
      const unfiled = document.getElementById('picker-unfiled').getBoundingClientRect()
      const hit = document.elementFromPoint(unfiled.left + unfiled.width / 2, unfiled.top + unfiled.height / 2)
      return hit !== null && hit.closest('#picker-unfiled') === document.getElementById('picker-unfiled')
    })
    assert.ok(reached, `${name}'s list can't be scrolled to unfiled`)
  }

  await shown.locator('li.note').first().locator('.more').tap()
  await shown.waitForFunction(() => document.getElementById('sheet').open)
  await shown.locator('#sheet-actions .action', { hasText: 'Move to project' }).tap()
  await shown.evaluate(height => window.showKeyboard_(height), KEYBOARD_PX)
  await shown.waitForTimeout(400)
  await check('Move to', await boxes('#sheet .panel', '#sheet-move .pick'))
  // Back with the keyboard still up: the actions page keeps the note's quote.
  await shown.locator('#sheet-back').tap()
  await shown.waitForTimeout(400)
  assert.equal(await shown.evaluate(() => getComputedStyle(document.querySelector('#sheet .head')).display), 'flex', 'the quote stayed hidden after Back')
  await shown.evaluate(() => window.showKeyboard_(0))
  await shown.waitForTimeout(100)
  assert.equal(await shown.evaluate(() => document.getElementById('sheet').hasAttribute('data-keyboard')), false, 'the menu kept its keyboard fit')
  await shown.keyboard.press('Escape')
  await shown.waitForFunction(() => !document.getElementById('sheet').open)

  await shown.evaluate(() => openPicker({}))
  await shown.evaluate(height => window.showKeyboard_(height), KEYBOARD_PX)
  await shown.waitForTimeout(400)
  await check('File under', await boxes('#picker .panel', '#picker-list .pick'))
})

test('Enter in the project search picks the first project it matches; with nothing typed it does nothing', async () => {
  await page.evaluate(() => openPicker({}))
  await page.waitForFunction(() => document.activeElement?.id === 'picker-search')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => document.getElementById('picker').open), true, 'Enter with nothing typed closed the picker')
  // "l" matches long and later: Enter takes the first drawn.
  const [first, count] = await page.evaluate(() => {
    const field = document.getElementById('picker-search')
    field.value = 'l'
    field.dispatchEvent(new Event('input'))
    const picks = document.querySelectorAll('#picker-list .pick')
    return [picks[0]?.dataset.key, picks.length]
  })
  assert.ok(count >= 2, `"l" matches ${count} projects, not several`)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => !document.getElementById('picker').open)
  assert.equal(await page.evaluate(() => chosen), first)
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'text', "focus isn't back in the note's field")
})

// Over 64 KB (65,536 UTF-8 bytes), as the hub counts: 'é' is two bytes.
const OVER = `${'é'.repeat(32 * 1024)}x`
const TOO_LONG = 'Too long: a note holds at most 64 KB'

test('Save on a note over 64 KB keeps the editor open and says it is too long', async () => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGH0C'
  const text = page.locator(`li.note[data-id="${id}"] .text`)
  const before = await text.textContent()
  await text.scrollIntoViewIfNeeded()
  await hold(page, text)
  await editorOpen()
  await page.locator('#editor-text').fill(OVER)
  await page.locator('#editor-save').tap()
  await page.locator('#editor-error', { hasText: TOO_LONG }).waitFor()
  assert.equal(await page.evaluate(() => document.getElementById('editor').open), true, 'the editor closed')
  assert.equal(await page.evaluate(() => document.getElementById('editor-text').value.length), OVER.length, 'the draft was lost')
  // Typing clears the message.
  await page.locator('#editor-text').press('Backspace')
  assert.equal(await page.locator('#editor-error').isHidden(), true, 'the message stayed while typing')
  await page.locator('#editor-cancel').tap()
  await editorShut()
  assert.equal(await text.textContent(), before, 'the note changed')
})

test('Save on a new note over 64 KB keeps it in the field, says it is too long, and sends nothing', async () => {
  const count = async () => {
    const changes = await fetch(`${HUB}/api/changes?since=0`, { headers: { authorization: `Bearer ${TOKEN}` } })
    return (await changes.json()).notes.length
  }
  const notes = await count()
  await page.locator('#text').focus()
  await page.locator('#text').fill(OVER)
  await page.locator('#save').tap()
  await page.locator('#save-error', { hasText: TOO_LONG }).waitFor()
  assert.equal(await page.evaluate(() => document.getElementById('text').value.length), OVER.length, 'the text left the field')
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('sp.outbox') ?? '[]').length), 0, 'a note was queued')
  assert.equal(await count(), notes, 'the hub got a note')
  await page.locator('#text').fill('')
  assert.equal(await page.locator('#save-error').isHidden(), true, 'the message stayed while typing')
  await page.locator('#close-capture').tap()
})

test('Retry on a refused note over 64 KB says it is too long and queues nothing', async t => {
  const refusedPage = await pageWith(devices['iPhone 15'])
  t.after(() => refusedPage.context().close())
  const item = { id: '01JA7K2M3Q9X4ZB6C8D0EFGH9Z', text: OVER, reason: 'not an object' }
  await refusedPage.context().addInitScript(refused => localStorage.setItem('sp.refused', JSON.stringify(refused)), [item])
  await refusedPage.goto(HUB)
  await refusedPage.locator('#refused li .btn', { hasText: 'Retry' }).first().tap()
  // The phone's own words, capitalised: the hub's reason for the same refusal starts lower case.
  await refusedPage.locator('#refused li .reason', { hasText: new RegExp(`^${TOO_LONG}$`) }).waitFor()
  assert.equal(await refusedPage.evaluate(() => JSON.parse(localStorage.getItem('sp.outbox') ?? '[]').length), 0, 'a note was queued')
  assert.equal(await refusedPage.locator('#refused li').count(), 1, 'the note left the refused list')
})

test('Save changes the note', async () => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGH0C'
  const text = page.locator(`li.note[data-id="${id}"] .text`)
  await text.scrollIntoViewIfNeeded()
  await hold(page, text)
  await editorOpen()
  await page.locator('#editor-text').fill('Rename the band setting to width')
  await page.locator('#editor-save').tap()
  await editorShut()
  await page.waitForFunction(id => document.querySelector(`li.note[data-id="${id}"] .text`)?.textContent.includes('to width'), id)
})

// Last: it moves a note, which the other tests' rows would notice.
test('picking a project on Move to moves the note and closes the menu', async () => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGH0B'
  await openMovePage(page.locator(`li.note[data-id="${id}"]`))
  await page.locator('#sheet-move .pick', { hasText: 'pane' }).tap()
  await sheetShut()
  await page.locator(`.group[data-key="github.com/me/pane"] li.note[data-id="${id}"]`).waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.closest('li.note')?.dataset.id), id, "focus isn't on the moved note's ⋯")
  // And the picker's list is back in its drawer, for File under.
  assert.equal(await page.evaluate(() => document.getElementById('picker-body').closest('dialog').id), 'picker')
})

// ---- filing a note as an issue: File as issue in the menu, then Drafts ----
// The test hub (hub.ts) files to me/ostrakon (public) and me/pane (private), and a note's text
// steers it: `[nodraft]` fails the draft, `[unsure]` gets no answer from GitHub, `[slow]` takes 6 s
// to file.

const SCREENS = process.env.SCREENS_DIR || '/tmp/ostrakon-phone-screens'

// Notes for one test, older than the rest so they sit last in their groups.
const push = async (...notes) => {
  const pushed = await fetch(`${HUB}/api/notes`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ notes: notes.map(one => ({ ...one, created: '2026-10-08T01:00:00.000Z', updated: '2026-10-08T01:00:00.000Z' })) }),
  })
  assert.equal(pushed.status, 200, await pushed.text())
}
// A step on a request straight at the hub, for setting up and tidying up.
const hubStep = async (path, body) => {
  const answer = await fetch(`${HUB}/api/requests${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  return answer.json()
}

const rowOf = (id, on = page) => on.locator(`li.note[data-id="${id}"]`)
const draftOf = (id, state, on = page) => on.locator(`#drafts-list li[data-note="${id}"]${state ? `[data-state="${state}"]` : ''}`)
const fileAction = (on = page) => on.locator('#sheet-actions .action', { hasText: 'File as issue' })
const requestOf = (id, on = page) => on.evaluate(note => Object.values(requests).find(request => request.note === note) ?? null, id)

const openMenu = async (id, on = page) => {
  const row = rowOf(id, on)
  await row.waitFor()
  await row.scrollIntoViewIfNeeded()
  await row.locator('.more').tap()
  await on.waitForFunction(() => document.getElementById('sheet').open)
  // The hub's filing setup, loaded with the page.
  await on.waitForFunction(() => filing.on)
}
const closeMenu = async (on = page) => {
  await on.locator('#sheet-cancel').tap()
  await on.waitForFunction(() => !document.getElementById('sheet').open)
}
// Asks for a draft from the menu, and waits for the hub's draft.
const askDraft = async id => {
  await openMenu(id)
  await fileAction().tap()
  await sheetShut()
  await draftOf(id, 'drafted').waitFor()
}
const tapIn = (item, name) => item.getByRole('button', { name, exact: true }).tap()

test('File as issue shows under a repo the hub files to, drafts the note, and File files it', async () => {
  const [covered, other] = ['01JA7K2M3Q9X4ZB6C8D0EFGK0A', '01JA7K2M3Q9X4ZB6C8D0EFGK0B']
  await push(
    note(covered, 'Crash when the repo is empty\nOpen ostrakon in a repo with no commits: it throws.', 'ostrakon'),
    note(other, 'Look at how the other tool files issues', 'elsewhere'),
  )
  await openMenu(other)
  assert.equal(await fileAction().count(), 0, 'File as issue shows under a repo the hub does not file to')
  await closeMenu()
  await openMenu(covered)
  assert.equal(await fileAction().isEnabled(), true, 'File as issue is off')
  await fileAction().tap()
  await sheetShut()
  await page.locator('#toast-text', { hasText: 'Asked for a draft' }).waitFor()
  const item = draftOf(covered, 'drafted')
  await item.waitFor()
  assert.equal(await page.locator('#drafts h2').textContent(), 'Drafts')
  assert.equal(await item.locator('.for').textContent(), 'me/ostrakon · public')
  assert.equal(await item.locator('.title').textContent(), 'Crash when the repo is empty')
  assert.equal(await item.locator('.labels').textContent(), 'bug')
  assert.match(await item.locator('.body').textContent(), /no commits: it throws\.$/)
  // The menu now says it's in Drafts, and doesn't ask again.
  await openMenu(covered)
  assert.equal(await fileAction().isDisabled(), true, 'File as issue can ask again')
  assert.match(await fileAction().textContent(), /in Drafts/)
  await closeMenu()
  await tapIn(item, 'File')
  // Filed: it leaves Drafts, and the note (sent, with the issue) leaves the inbox.
  await draftOf(covered).waitFor({ state: 'detached' })
  await rowOf(covered).waitFor({ state: 'detached' })
  await page.locator('#toast-text', { hasText: /Filed · me\/ostrakon#\d+/ }).waitFor()
  assert.equal(await page.locator('#drafts').isHidden(), true, 'Drafts shows with nothing in it')
})

test('New draft drafts again, and Discard drops the request and keeps the note', async () => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGK0C'
  await push(note(id, 'Band chips cut a word in half', 'pane'))
  await askDraft(id)
  const item = draftOf(id, 'drafted')
  assert.equal(await item.locator('.for').textContent(), 'me/pane · private')
  assert.equal((await requestOf(id)).revision, 1)
  await tapIn(item, 'New draft')
  await page.waitForFunction(note => Object.values(requests).find(request => request.note === note)?.revision === 2, id)
  await draftOf(id, 'drafted').waitFor()
  await tapIn(draftOf(id, 'drafted'), 'Discard')
  await draftOf(id).waitFor({ state: 'detached' })
  assert.equal(await rowOf(id).count(), 1, 'Discard took the note away')
  await openMenu(id)
  assert.equal(await fileAction().isEnabled(), true, 'File as issue is off after Discard')
  await closeMenu()
})

test("an unsure filing: the person checks GitHub, then says Not filed or It's there", async () => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGK0D'
  await push(note(id, '[unsure] The hub test flakes on a slow disk', 'ostrakon'))
  await askDraft(id)
  await tapIn(draftOf(id, 'drafted'), 'File')
  const item = draftOf(id, 'unsure')
  await item.waitFor()
  assert.equal(await item.locator('.reason').first().textContent(), "Couldn't tell if it was filed. Check GitHub.")
  const link = item.locator('a')
  assert.equal(await link.getAttribute('href'), 'https://github.com/me/ostrakon/issues')
  assert.equal(await link.getAttribute('target'), '_blank')
  assert.equal(await link.getAttribute('rel'), 'noopener')
  // Not filed: filed again, and (this hub never answers) unsure again.
  const before = (await requestOf(id)).updated
  await tapIn(item, 'Not filed')
  await page.waitForFunction(
    ([note, was]) => {
      const request = Object.values(requests).find(one => one.note === note)
      return request?.state === 'unsure' && request.updated !== was
    },
    [id, before],
  )
  // It's there: a URL in another repo is refused, under the field; the right one files it.
  await tapIn(draftOf(id, 'unsure'), "It's there")
  const field = draftOf(id, 'unsure').locator('input')
  assert.equal(await page.evaluate(() => document.activeElement?.type), 'url', "the URL field doesn't have focus")
  await field.fill('https://github.com/me/pane/issues/3')
  await tapIn(draftOf(id, 'unsure'), 'Save')
  await draftOf(id, 'unsure').locator('.reason', { hasText: 'expected an issue URL in me/ostrakon' }).waitFor()
  assert.equal(await field.inputValue(), 'https://github.com/me/pane/issues/3', 'the URL typed was wiped')
  await field.fill('https://github.com/me/ostrakon/issues/77')
  await tapIn(draftOf(id, 'unsure'), 'Save')
  await draftOf(id).waitFor({ state: 'detached' })
  await rowOf(id).waitFor({ state: 'detached' })
  await page.locator('#toast-text', { hasText: 'Filed · me/ostrakon#77' }).waitFor()
})

test('Discard on an unsure filing says the issue may exist, and drops the request', async () => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGK0M'
  await push(note(id, '[unsure] The band drops a chip on resize', 'ostrakon'))
  await askDraft(id)
  await tapIn(draftOf(id, 'drafted'), 'File')
  const item = draftOf(id, 'unsure')
  await item.waitFor()
  assert.equal(await item.locator('.state').textContent(), 'Discard stops the hub checking. The issue may still exist.')
  await (await import('node:fs/promises')).mkdir(SCREENS, { recursive: true })
  await item.screenshot({ path: `${SCREENS}/drafts-unsure.png` })
  await tapIn(item, 'Discard')
  await draftOf(id).waitFor({ state: 'detached' })
  assert.equal((await requestOf(id)) ?? null, null)
  assert.equal(await rowOf(id).count(), 1, 'Discard took the note away')
})

test('a request waiting to file behind another can be discarded, and is never filed', async () => {
  const [slow, behind] = ['01JA7K2M3Q9X4ZB6C8D0EFGK0J', '01JA7K2M3Q9X4ZB6C8D0EFGK0K']
  await push(note(slow, '[slow] Pairing times out on a slow link', 'ostrakon'), note(behind, 'The pane loses focus after a resize', 'ostrakon'))
  await askDraft(slow)
  await askDraft(behind)
  await tapIn(draftOf(slow, 'drafted'), 'File')
  await draftOf(slow, 'filing').waitFor()
  await tapIn(draftOf(behind, 'drafted'), 'File')
  const item = draftOf(behind, 'approved')
  await item.waitFor()
  assert.equal(await item.locator('.state').textContent(), 'waiting to file')
  await (await import('node:fs/promises')).mkdir(SCREENS, { recursive: true })
  await item.screenshot({ path: `${SCREENS}/drafts-approved.png` })
  await tapIn(item, 'Discard')
  await draftOf(behind).waitFor({ state: 'detached' })
  await draftOf(slow).waitFor({ state: 'detached', timeout: 15000 })
  // The hub's own record: filed one, never the other.
  const feed = await fetch(`${HUB}/api/changes?since=1&requests=1`, { headers: { authorization: `Bearer ${TOKEN}` } }).then(answer => answer.json())
  const ended = id => feed.requests.filter(request => request.note === id).at(-1)
  assert.equal(ended(slow)?.state, 'filed')
  assert.deepEqual([ended(behind)?.state, ended(behind)?.issue], ['discarded', null])
})

test('a draft that fails shows why, with Retry and Discard', async () => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGK0E'
  await push(note(id, '[nodraft] Write up the hub setup', 'pane'))
  await openMenu(id)
  await fileAction().tap()
  await sheetShut()
  const item = draftOf(id, 'failed')
  await item.waitFor()
  assert.equal(await item.locator('.reason').textContent(), 'drafting timed out')
  const before = (await requestOf(id)).updated
  await tapIn(item, 'Retry')
  await page.waitForFunction(
    ([note, was]) => {
      const request = Object.values(requests).find(one => one.note === note)
      return request?.state === 'failed' && request.updated !== was
    },
    [id, before],
  )
  await tapIn(draftOf(id, 'failed'), 'Discard')
  await draftOf(id).waitFor({ state: 'detached' })
})

test("under a repo the hub couldn't check, File as issue is off and says so, until the hub can", async t => {
  const [unchecked, covered] = ['01JA7K2M3Q9X4ZB6C8D0EFGK0N', '01JA7K2M3Q9X4ZB6C8D0EFGK0P']
  await push(note(unchecked, 'Check the probe deadline', 'down'), note(covered, 'Probe four at a time', 'ostrakon'))
  const short = await pageWith(devices['iPhone 15'])
  t.after(() => short.context().close())
  const openFor = async id => {
    const row = rowOf(id, short)
    await row.waitFor()
    await row.scrollIntoViewIfNeeded()
    await row.locator('.more').tap()
    await short.waitForFunction(() => document.getElementById('sheet').open)
  }
  const answer = body => short.route('**/api/filing', route => route.fulfill({ json: body }))
  // The hub takes longer than the phone waits: nothing is known, and the next menu asks again.
  await short.route('**/api/filing', route => route.abort())
  await short.goto(HUB)
  await short.waitForFunction(() => isFilingStale)
  await short.unroute('**/api/filing')
  // GitHub didn't answer the hub's check of me/down.
  const error = "couldn't tell whether the GitHub token can file to me/down (HTTP 502), so the list leaves them out"
  await answer({ on: true, repos: [{ repo: 'me/ostrakon', public: true }], error })
  await openFor(unchecked)
  await short.waitForFunction(() => filing.error !== undefined)
  await fileAction(short).waitFor()
  assert.equal(await fileAction(short).isDisabled(), true, "File as issue is on under a repo the hub couldn't check")
  assert.match(await fileAction(short).textContent(), /hub couldn't check this repo/)
  await closeMenu(short)
  await openMenu(covered, short)
  assert.equal(await fileAction(short).isEnabled(), true, 'File as issue is off under a repo the hub files to')
  await closeMenu(short)
  // GitHub answers for me/down: the next menu asks, and the action is on.
  await short.unroute('**/api/filing')
  await answer({
    on: true,
    repos: [
      { repo: 'me/ostrakon', public: true },
      { repo: 'me/down', public: false },
    ],
  })
  await openMenu(unchecked, short)
  await short.waitForFunction(() => filing.error === undefined)
  await short.waitForFunction(() => document.querySelector('#sheet-actions [data-key="File as issue"]')?.disabled === false)
  assert.doesNotMatch(await fileAction(short).textContent(), /couldn't check/)
  await closeMenu(short)
  // A full list without me/down: no action, as before.
  await short.unroute('**/api/filing')
  await short.evaluate(() => loadFiling())
  await short.waitForFunction(() => !filing.repos.some(known => known.repo === 'me/down'))
  await openMenu(unchecked, short)
  assert.equal(await fileAction(short).count(), 0, "File as issue shows under a repo the hub doesn't file to")
})

test('when the hub answers File as issue with a reason of its own, the phone shows it and stays online', async t => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGK0Q'
  await push(note(id, 'Say why the hub could not list its repos', 'ostrakon'))
  const busy = await pageWith(devices['iPhone 15'])
  t.after(() => busy.context().close())
  const reason = "couldn't read which repos the hub files to: HTTP 401: Bad credentials"
  await busy.route('**/api/requests', route =>
    route.request().method() === 'POST' ? route.fulfill({ status: 503, json: { error: reason } }) : route.fallback(),
  )
  await busy.goto(HUB)
  await openMenu(id, busy)
  await fileAction(busy).tap()
  await busy.locator('#toast-text', { hasText: reason }).waitFor()
  assert.doesNotMatch(await busy.locator('#status').textContent(), /hub offline/)
  assert.equal(await busy.evaluate(() => online), true, 'the phone took the hub for offline')
})

test('File as issue that is off dims its name, not the reason under it', async t => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGK0R'
  await push(note(id, 'Dim the action, not its reason', 'ostrakon'))
  const dim = await pageWith(devices['iPhone 15'])
  t.after(() => dim.context().close())
  await dim.goto(HUB)
  await dim.waitForFunction(() => filing.on)
  // Off because the hub stopped answering.
  await dim.route('**/api/**', route => route.abort())
  await dim.evaluate(() => startPoll())
  await dim.locator('#status', { hasText: 'hub offline' }).waitFor()
  await openMenu(id, dim)
  const opacity = selector =>
    fileAction(dim)
      .locator(selector)
      .evaluate(element => getComputedStyle(element).opacity)
  assert.equal(await opacity('.what'), '0.45')
  assert.equal(await opacity('.sub'), '1')
})

test("while the hub can't be reached, filing's buttons are off and nothing is queued", async t => {
  const [drafted, plain] = ['01JA7K2M3Q9X4ZB6C8D0EFGK0F', '01JA7K2M3Q9X4ZB6C8D0EFGK0G']
  await push(note(drafted, 'Pair codes expire too soon', 'ostrakon'), note(plain, 'Retry the pairing claim once', 'ostrakon'))
  await askDraft(drafted)
  const { request } = await hubStep('', { note: drafted })
  t.after(() => hubStep(`/${request.id}/discard`))
  const away = await pageWith(devices['iPhone 15'])
  t.after(() => away.context().close())
  await away.goto(HUB)
  await draftOf(drafted, 'drafted', away).waitFor()
  await away.waitForFunction(() => filing.on)
  // The hub stops answering; the next poll finds out.
  await away.route('**/api/**', route => route.abort())
  await away.evaluate(() => startPoll())
  await away.locator('#status', { hasText: 'hub offline' }).waitFor()
  const buttons = draftOf(drafted, 'drafted', away).locator('button')
  assert.equal(await buttons.count(), 3)
  for (const one of await buttons.all()) assert.equal(await one.isDisabled(), true, `${await one.textContent()} is on offline`)
  await openMenu(plain, away)
  assert.equal(await fileAction(away).isDisabled(), true, 'File as issue is on offline')
  assert.match(await fileAction(away).textContent(), /hub offline/)
  // A click that gets through anyway does nothing either.
  await away.evaluate(() => {
    document.querySelector('#sheet-actions [data-key="File as issue"]').click()
    for (const one of document.querySelectorAll('#drafts-list button')) one.click()
  })
  await away.waitForTimeout(300)
  assert.deepEqual(await away.evaluate(() => JSON.parse(localStorage.getItem('sp.outbox') ?? '[]')), [], 'something was queued')
  assert.equal((await requestOf(drafted, away)).state, 'drafted')
})

// Screenshots of Drafts and of the menu with File as issue, light and dark, for a person to look at.
test('screenshots: Drafts with a draft, and the menu with File as issue', async t => {
  const id = '01JA7K2M3Q9X4ZB6C8D0EFGK0H'
  await push(
    note(id, "The menu jumps when opened twice\nOpen a note's menu, close it and open it again: the panel drops a few pixels before it rises.", 'ostrakon'),
  )
  const { request } = await hubStep('', { note: id })
  t.after(() => hubStep(`/${request.id}/discard`))
  const { mkdir } = await import('node:fs/promises')
  await mkdir(SCREENS, { recursive: true })
  for (const colorScheme of ['light', 'dark']) {
    const shot = await pageWith({ ...devices['iPhone 15'], colorScheme })
    await shot.goto(HUB)
    await draftOf(id, 'drafted', shot).waitFor()
    await shot.locator('#drafts').screenshot({ path: `${SCREENS}/drafts-${colorScheme}.png` })
    await shot.screenshot({ path: `${SCREENS}/inbox-${colorScheme}.png` })
    await openMenu('01JA7K2M3Q9X4ZB6C8D0EFGH0A', shot)
    await shot.waitForTimeout(500)
    await shot.screenshot({ path: `${SCREENS}/sheet-${colorScheme}.png` })
    await shot.context().close()
  }
})
