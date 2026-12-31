#!/usr/bin/env node
/* ---------------------------------------------------------------------------
   Browser suite: drives the real app (built with --mode e2e, so Supabase is the
   in-memory fake in tests/mock-supabase.ts) in your local Chrome.

     npm run test:e2e            (builds dist-e2e/, then runs this)

   The server applies the production Content-Security-Policy from
   dist-e2e/_headers, so a CSP violation anywhere fails the run, as does any
   console error, page error or failed same-origin request.
   --------------------------------------------------------------------------- */

import puppeteer from 'puppeteer-core'
import { createServer } from 'node:http'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../dist-e2e/', import.meta.url))
if (!existsSync(ROOT)) {
  console.error('dist-e2e/ is missing — run `npm run build:e2e` first (npm run test:e2e does both).')
  process.exit(1)
}
const CSP = readFileSync(join(ROOT, '_headers'), 'utf8').match(/Content-Security-Policy:\s*(.+)/)[1].replace(/\s*upgrade-insecure-requests/, '')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json' }

const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  let file = normalize(join(ROOT, path))
  if (!file.startsWith(normalize(ROOT))) return res.writeHead(403).end()
  if (path.startsWith('/.netlify/')) return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"not_found"}')
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(ROOT, 'index.html')
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': CSP, 'X-Frame-Options': 'DENY' })
  res.end(readFileSync(file))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const BASE = `http://127.0.0.1:${server.address().port}`

const chrome = process.env.CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync)
if (!chrome) {
  console.error('No Chrome found; set CHROME_PATH.')
  process.exit(1)
}
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] })

let failures = 0
let passes = 0
function check(name, ok, detail = '') {
  if (ok) passes++
  else {
    failures++
    console.log(`  ✖ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A fresh signed-out page, with error capture and optionally a pinned clock / timezone. */
async function newPage({ mobile = false, now = null, tz = null } = {}) {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  page.errors = []
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource.*404/.test(m.text()) && page.errors.push(`console: ${m.text()}`))
  page.on('pageerror', (e) => page.errors.push(`pageerror: ${e.message}`))
  page.on('requestfailed', (r) => r.url().startsWith(BASE) && page.errors.push(`requestfailed: ${r.url()}`))
  if (tz) await page.emulateTimezone(tz)
  await page.setViewport(mobile ? { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { width: 1366, height: 900 })
  await page.evaluateOnNewDocument((now) => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`))
    if (now) {
      const fixed = new Date(now).getTime()
      const Real = Date
      globalThis.__E2E_NOW__ = now
      globalThis.Date = class extends Real {
        constructor(...a) {
          super(...(a.length ? a : [fixed]))
        }
        static now() {
          return fixed
        }
      }
    }
  }, now)
  return { page, ctx }
}

async function signIn(page) {
  await page.goto(BASE + '/', { waitUntil: 'networkidle0' })
  await page.type('input[type=email]', 'asha@example.com')
  await page.type('input[type=password]', 'mock-password')
  await clickText(page, 'button[type=submit]', /./)
  await sees(page, /Overall, you/)
}
const sees = (page, re) => page.waitForFunction((src) => new RegExp(src, 'i').test(document.body.innerText), { timeout: 10000 }, re.source)
const clickLabel = (page, label) => page.locator(`[aria-label="${label}"]:not([disabled])`).setTimeout(4000).click()
/** A client-side move, so what was just written is still in the fake. */
const go = (page, path) =>
  page.evaluate((path) => {
    history.pushState({}, '', path)
    dispatchEvent(new PopStateEvent('popstate', { state: {} }))
  }, path)
async function clickText(page, selector, re) {
  const ok = await page.$$eval(selector, (els, src) => {
    const el = els.find((e) => new RegExp(src, 'i').test(e.textContent ?? '') && e.offsetParent !== null)
    el?.click()
    return !!el
  }, re.source)
  if (!ok) throw new Error(`No ${selector} matching ${re}`)
}
const text = (page) => page.evaluate(() => document.body.innerText)

/* Each part has its own browser context and its own fake, so they run side
   by side, a few at a time. */
const parts = []
const step = (name, fn) => parts.push(() => run(name, fn))
async function run(name, fn) {
  try {
    await fn()
  } catch (e) {
    check(name, false, e.message)
  }
}

console.log(`e2e against ${BASE}`)

/* 1. Signing in ------------------------------------------------------------ */
step('sign in', async () => {
  const { page, ctx } = await newPage()
  await page.goto(BASE + '/', { waitUntil: 'networkidle0' })
  await page.type('input[type=email]', 'asha@example.com')
  await page.type('input[type=password]', 'wrong-password')
  await clickText(page, 'button[type=submit]', /./)
  await sleep(500)
  check('a wrong password stays on the sign-in screen, and says so', /password/i.test(await text(page)) && !/Overall/.test(await text(page)))
  check('no errors while signing in', !page.errors.length, page.errors.join(' | '))
  await ctx.close()
})

/* A first visit keeps its page ---------------------------------------------- */
step('first visit', async () => {
  const { page, ctx } = await newPage()
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('input[type=email]')
  await page.evaluate(() => (globalThis.__samePage = true))
  await page.type('input[type=email]', 'asha@example.com')
  await page.waitForFunction(() => navigator.serviceWorker.controller, { timeout: 10000 }).catch(() => {})
  await sleep(700)
  const now = await page.evaluate(() => ({ controlled: !!navigator.serviceWorker.controller, same: !!globalThis.__samePage, email: document.querySelector('input[type=email]')?.value })).catch((e) => ({ error: e.message }))
  check('the offline worker takes over without reloading a new visitor’s page', now.controlled && now.same && now.email === 'asha@example.com', JSON.stringify(now))
  await ctx.close()
})

/* 2. Adding an expense changes the balance, and markup stays text ------------- */
step('add an expense', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  const net = () => page.evaluate(() => document.querySelector('.bill .num').textContent)
  const before = await net()
  await page.evaluate(() => (window.__xss = 0))

  await go(page, '/groups')
  await sees(page, /Flat 4B/)
  await clickText(page, 'a', /Flat 4B/)
  await sees(page, /Blinkit groceries/)
  await page.keyboard.press('n')
  await page.waitForSelector('[aria-label="Description"]', { timeout: 4000 })
  check('adding from a group starts with the group', /Flat 4B/.test(await page.$eval('[role=dialog]', (d) => d.innerText)))
  await page.type('[aria-label="Description"]', '<img src=x onerror="window.__xss=1"> chai')
  await page.type('[role=dialog] input[inputmode]', '100+200x')
  await clickText(page, '[role=dialog] button', /^(save|add expense|add)$/)
  await sees(page, /onerror=/)
  const xss = await page.evaluate(() => ({ ran: window.__xss, img: !!document.querySelector('img[src="x"]') }))
  check('markup in a description is not executed', xss.ran === 0 && !xss.img, JSON.stringify(xss))
  const saved = await page.evaluate(() => globalThis.__mock.expenses[0])
  check('arithmetic is worked out and letters are refused', saved.amount === '300.00', saved.amount)
  check('split between the whole group, to the paisa', saved.expense_splits.length === 3 && saved.expense_splits.every((s) => s.amount === '100.00'), JSON.stringify(saved.expense_splits))
  await go(page, '/')
  await sees(page, /Overall, you/)
  check('the balance moved', (await net()) !== before, before)
  check('no errors while adding', !page.errors.length, page.errors.join(' | '))
  await ctx.close()
})

/* 3. Offline: kept, counted, and sent on reconnect ----------------------------- */
step('offline', async () => {
  const { page, ctx } = await newPage({ mobile: true })
  await signIn(page)
  await page.setOfflineMode(true)
  await clickLabel(page, 'Add expense')
  await page.waitForSelector('[aria-label="Description"]', { timeout: 4000 })
  await page.type('[aria-label="Description"]', 'Tea with no signal')
  await page.type('[role=dialog] input[inputmode]', '40')
  await clickText(page, '[role=dialog] button', /^split with/)
  await sleep(400)
  await clickText(page, '[role=dialog] button', /Ravi Kumar/)
  await sleep(200)
  await clickText(page, '[role=dialog] button', /^(done|use|continue)/).catch(() => undefined)
  await sleep(400)
  await clickText(page, '[role=dialog] button', /^(save|add expense|add)$/)
  await sees(page, /1 waiting/)
  check('an offline expense is counted as waiting', true)
  await page.setOfflineMode(false)
  await page.waitForFunction(() => globalThis.__mock.expenses.some((e) => e.description === 'Tea with no signal'), { timeout: 6000 })
  await page.waitForFunction(() => !/to sync|waiting/.test(document.body.innerText), { timeout: 6000 })
  check('and is sent once, on reconnect', (await page.evaluate(() => globalThis.__mock.expenses.filter((e) => e.description === 'Tea with no signal').length)) === 1)
  await ctx.close()
})

/* A sheet comes down with the finger -------------------------------------------- */
step('pull a sheet down', async () => {
  const { page, ctx } = await newPage({ mobile: true })
  await signIn(page)
  const top = () => page.evaluate(() => Math.round(document.querySelector('[role=dialog]')?.getBoundingClientRect().top ?? -1))
  await clickLabel(page, 'Add expense')
  await page.waitForSelector('[data-sheet-top]', { timeout: 4000 })
  await sleep(500)
  const rest = await top()
  await swipe(page, [150, rest + 8], [150, rest + 90], { ms: 200, rest: 120 })
  check('a short pull that stops springs back', (await top()) === rest, `${rest} then ${await top()}`)
  const finger = await page.touchscreen.touchStart(150, rest + 8)
  await finger.move(150, rest + 68)
  check('the sheet follows the finger exactly', (await top()) === rest + 60, `${rest} then ${await top()}`)
  await sleep(100)
  await finger.end()
  await sleep(400)
  await swipe(page, [150, rest + 8], [150, rest + 100], { ms: 50 })
  await noSheet(page)
  check('a quick flick down closes it', true)
  clean(page, 'pulling a sheet')
  await ctx.close()
})

/* 3b. Saved, but the answer never came back: still one of each ------------------ */
step('lost answers', async () => {
  const { page, ctx } = await newPage({ mobile: true })
  await signIn(page)
  const count = (list, key, value) => page.evaluate((l, k, v) => globalThis.__mock[l].filter((x) => x[k] === v).length, list, key, value)
  const settled = () => page.waitForFunction(() => !/to sync|waiting/.test(document.body.innerText), { timeout: 6000 })
  await page.evaluate(() => (globalThis.__loseAnswers = 1))
  await clickLabel(page, 'Add expense')
  await page.waitForSelector('[aria-label="Description"]', { timeout: 4000 })
  await page.type('[aria-label="Description"]', 'Tea on a bad line')
  await page.type('[role=dialog] input[inputmode]', '40')
  await clickText(page, '[role=dialog] button', /^split with/)
  await sleep(400)
  await clickText(page, '[role=dialog] button', /Ravi Kumar/)
  await sleep(200)
  await clickText(page, '[role=dialog] button', /^(done|use|continue)/).catch(() => undefined)
  await sleep(400)
  await clickText(page, '[role=dialog] button', /^(save|add expense|add)$/)
  await sleep(600)
  check('the lost answer happened', (await page.evaluate(() => globalThis.__loseAnswers)) === 0)
  await page.evaluate(() => dispatchEvent(new Event('online')))
  await settled()
  await sleep(300)
  check('an expense whose answer was lost is saved once', (await count('expenses', 'description', 'Tea on a bad line')) === 1, String(await count('expenses', 'description', 'Tea on a bad line')))
  // One payment is kept on the phone and sent again on reconnect.
  const ravi = '00000000-0000-4000-8000-000000000002'
  const payments = () => page.evaluate(() => globalThis.__mock.settlements.length)
  await go(page, '/friends/' + ravi)
  await sees(page, /Ravi owes you/)
  const one = await payments()
  await clickText(page, 'main button', /^settle up$/)
  await page.evaluate(() => (globalThis.__loseAnswers = 1))
  await tap(page, /^record payment/)
  await noSheet(page)
  await page.evaluate(() => dispatchEvent(new Event('online')))
  await settled()
  await sleep(300)
  check('and so is a payment', (await payments()) === one + 1, one + ' then ' + (await payments()))
  await ctx.close()

  // Several at once stay on screen with the error, and are pressed again.
  const again = await newPage()
  await signIn(again.page)
  const many = () => again.page.evaluate(() => globalThis.__mock.settlements.length)
  await again.page.evaluate((from_user) => {
    const now = new Date().toISOString()
    globalThis.__mock.settlements.unshift({ id: '00000000-0000-4000-8000-000000009003', group_id: null, from_user, to_user: '00000000-0000-4000-8000-000000000001', amount: '200.00', note: null, settled_on: now.slice(0, 10), created_by: from_user, created_at: now, confirmed_at: null, deleted_at: null })
    document.dispatchEvent(new Event('visibilitychange'))
  }, ravi)
  await sees(again.page, /Ravi Kumar says they paid you/)
  await go(again.page, '/friends/' + ravi)
  await sees(again.page, /Ravi owes you/)
  const two = await many()
  await clickText(again.page, 'main button', /^settle up$/)
  await again.page.evaluate(() => (globalThis.__loseAnswers = 1))
  await tap(again.page, /^record all 2 payments/)
  await tap(again.page, /^record all 2 payments/)
  await noSheet(again.page)
  check('and so are several, recorded again after an error', (await many()) === two + 2, two + ' then ' + (await many()))
  await again.ctx.close()
})

/* 4. Repeating expenses and settings are written ------------------------------- */
step('recurring + settings', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  await go(page, '/recurring')
  await sees(page, /Rent/)
  await clickLabel(page, 'Change Rent')
  await page.waitForSelector('[role=dialog] input[type=date]', { timeout: 4000 })
  await clickText(page, '[role=dialog] [role=radio], [role=dialog] button', /^start$/)
  await clickText(page, '[role=dialog] button', /save changes/)
  await sees(page, /Saved/)
  const rule = await page.evaluate(() => globalThis.__mock.recurring_expenses[0])
  check('a rule moves to the start of the month', rule.day_of_month === 1 && rule.next_run.endsWith('-01'), JSON.stringify([rule.day_of_month, rule.next_run]))

  await go(page, '/settings/notifications')
  await sees(page, /Daily digest/)
  await clickText(page, 'button', /^daily digest/)
  await page.waitForFunction(() => globalThis.__mock.profiles[0].email_cadence === 'daily', { timeout: 4000 })
  check('the email cadence is saved', true)
  check('no errors in settings', !page.errors.length, page.errors.join(' | '))
  await ctx.close()
})

/* 5. Every route, desktop and phone --------------------------------------------- */
const ROUTES = ['/', '/groups', '/groups/00000000-0000-4000-8000-000000000101', '/groups/00000000-0000-4000-8000-000000000101/settings', '/friends/00000000-0000-4000-8000-000000000002', '/expense/00000000-0000-4000-8000-000000000201', '/activity', '/insights', '/account', '/recurring', '/categories', '/trash', '/help', '/admin']
for (const mobile of [false, true]) {
  const where = mobile ? 'phone' : 'desktop'
  step(`routes ${where}`, async () => {
    const { page, ctx } = await newPage({ mobile })
    await signIn(page)
    for (const r of ROUTES) {
      await page.goto(BASE + r, { waitUntil: 'networkidle0' })
      await sleep(400)
      const t = await page.$eval('main', (m) => m.innerText).catch(() => '')
      check(`${r} renders (${where})`, t.length > 40 && !/Something went wrong|is gone|Could not load/.test(t), t.slice(0, 80))
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${where}${r.replace(/\/|0{4,}|-/g, '_')}.png`, fullPage: true })
      if (mobile) {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        check(`${r} has no sideways scroll on a phone`, overflow <= 1, `${overflow}px`)
        const small = await page.evaluate(() =>
          [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea')]
            .filter((e) => e.offsetParent !== null && parseFloat(getComputedStyle(e).fontSize) < 16)
            .map((e) => e.name || e.placeholder || e.tagName),
        )
        check(`${r} inputs are 16px+ (no iOS zoom)`, !small.length, small.join(', '))
      }
      const unnamed = await page.evaluate(() => [...document.querySelectorAll('button, a')].filter((e) => e.offsetParent !== null && !(e.innerText.trim() || e.getAttribute('aria-label') || e.title)).map((e) => e.outerHTML.slice(0, 90)))
      check(`${r} has a name on every control (${where})`, !unnamed.length, unnamed.join(' '))
    }
    check(`no errors across routes (${where})`, !page.errors.length, page.errors.slice(0, 3).join(' | '))
    await ctx.close()
  })
}

/* 6. Admin tabs, search, launch shortcuts, old links, theme ----------------------- */
step('admin tabs', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  await go(page, '/admin')
  await sees(page, /Last 30 days/)
  for (const [tab, expected] of [['People', /Meera Iyer/], ['Access', /Invite only/], ['Failures', /TypeError: example/], ['Audit trail', /set setting/], ['Overview', /Last 30 days/]]) {
    await sleep(200)
    await clickText(page, 'main button', new RegExp('^' + tab + '$'))
    await sees(page, expected)
    check(`admin ${tab}`, true)
  }
  check('no errors in admin', !page.errors.length, page.errors.join(' | '))
  await ctx.close()
})

step('search, shortcuts and links', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  await page.keyboard.down('Control')
  await page.keyboard.press('k')
  await page.keyboard.up('Control')
  await page.waitForSelector('[role=dialog]', { timeout: 3000 })
  await sleep(200)
  await page.keyboard.type('toit')
  await sleep(400)
  check('search finds an expense', /Dinner at Toit/.test(await page.$eval('[role=dialog]', (d) => d.innerText)))
  await page.keyboard.press('Escape')
  await sleep(400)
  check('Escape closes search', !(await page.$('[role=dialog]')))

  await page.goto(BASE + '/?add=1', { waitUntil: 'networkidle0' })
  await page.waitForSelector('[role=dialog]', { timeout: 3000 })
  check('?add=1 opens the add sheet and leaves the address', !page.url().includes('add=1'))

  await page.goto(BASE + '/#/expense/00000000-0000-4000-8000-000000000201', { waitUntil: 'networkidle0' })
  await page.reload({ waitUntil: 'networkidle0' })
  await sees(page, /Dinner at Toit/)
  check('a link from the old app still opens its expense', !page.url().includes('#'), page.url())

  await go(page, '/account')
  await sees(page, /Theme/)
  await clickText(page, 'main button', /^light$/)
  await sleep(300)
  check('theme switches to light', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light')
  check('no errors in search and links', !page.errors.length, page.errors.join(' | '))
  await ctx.close()
})

/* 7. The things people do every day ------------------------------------------------ */
const FLAT = '/groups/00000000-0000-4000-8000-000000000101'
/** Presses a button in the sheet on top. */
const tap = async (page, re) => {
  await page.waitForFunction((src) => [...(([...document.querySelectorAll('[role=dialog]')].at(-1))?.querySelectorAll('button') ?? [])].some((b) => !b.disabled && new RegExp(src, 'i').test(b.innerText)), { timeout: 5000 }, re.source)
  await page.evaluate((src) => [...[...document.querySelectorAll('[role=dialog]')].at(-1).querySelectorAll('button')].find((b) => !b.disabled && new RegExp(src, 'i').test(b.innerText)).click(), re.source)
  await sleep(350)
}
/**
 * One finger from a to b in `ms`, holding still for `rest` ms before it lifts.
 * The times are written on the events, so a slow computer cannot turn a flick
 * into a rest.
 */
const swipe = async (page, [x, y], [toX, toY], { ms = 60, rest = 0 } = {}) => {
  const cdp = await page.createCDPSession()
  const began = Date.now()
  const send = (type, at, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints, timestamp: (began + at) / 1000 })
  const steps = 6
  await send('touchStart', 0, { x, y })
  for (let i = 1; i <= steps; i++) await send('touchMove', (ms / steps) * i, { x: x + ((toX - x) * i) / steps, y: y + ((toY - y) * i) / steps })
  await send('touchEnd', ms + rest + 1)
  await cdp.detach()
  await sleep(450)
}
const noSheet = (page) => page.waitForFunction(() => !document.querySelector('[role=dialog]'), { timeout: 5000 })
const row = (page, table, field, value) => page.evaluate((t, f, v) => globalThis.__mock[t].find((r) => r[f] === v), table, field, value)
const fill = async (page, label, value) => {
  const el = await page.waitForSelector(`[aria-label="${label}"]`, { timeout: 4000 })
  await el.focus()
  await el.evaluate((i) => i.select())
  await page.keyboard.press('Backspace')
  await el.type(value)
}
const clean = (page, what) => check(`no errors: ${what}`, !page.errors.length, page.errors.join(' | '))

step('edit, comment, delete, undo', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  const id = '00000000-0000-4000-8000-000000000201'
  await go(page, '/expense/' + id)
  await sees(page, /Dinner at Toit/)
  await clickLabel(page, 'Edit')
  await fill(page, 'Description', 'Dinner at Toit, corrected')
  const amount = await page.$('[role=dialog] input[inputmode]')
  await amount.focus()
  await amount.evaluate((i) => i.select())
  await amount.type('3000')
  await tap(page, /save changes/)
  await noSheet(page)
  await sees(page, /corrected/)
  const e = await row(page, 'expenses', 'id', id)
  check('an edit saves, and the split follows the new amount', Number(e.amount) === 3000 && e.expense_splits.every((x) => Number(x.amount) === 1000), JSON.stringify(e.expense_splits))
  await page.type('[aria-label="Comment"]', 'Fixed the total')
  await clickLabel(page, 'Send')
  await sees(page, /Fixed the total/)
  check('a comment is posted', true)
  await clickLabel(page, 'Delete')
  await sleep(400)
  if (await page.$('[role=dialog]')) await tap(page, /delete/)
  await page.waitForFunction((i) => globalThis.__mock.expenses.find((x) => x.id === i).deleted_at, { timeout: 4000 }, id)
  await sees(page, /Deleted "/)
  await clickText(page, '[aria-live] button', /^undo$/)
  await page.waitForFunction((i) => !globalThis.__mock.expenses.find((x) => x.id === i).deleted_at, { timeout: 4000 }, id)
  check('delete can be undone', true)
  clean(page, 'editing')
  await ctx.close()
})

step('every way to split', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  await go(page, FLAT)
  await sees(page, /Blinkit groceries/)
  const cases = [
    ['exact', /^exact/, { 'Amount for You': '100', 'Amount for Ravi Kumar': '150', 'Amount for Meera Iyer': '50' }, [100, 150, 50]],
    ['percent', /^percent/, { 'Percent for You': '50', 'Percent for Ravi Kumar': '30', 'Percent for Meera Iyer': '20' }, [150, 90, 60]],
    ['shares', /^shares/, { 'Shares for You': '1', 'Shares for Ravi Kumar': '2', 'Shares for Meera Iyer': '3' }, [50, 100, 150]],
    ['adjust', /^adjust/, { 'Extra for Ravi Kumar': '30' }, [90, 120, 90]],
  ]
  for (const [mode, chip, figures, want] of cases) {
    await page.keyboard.press('n')
    await fill(page, 'Description', `Split ${mode}`)
    await page.type('[role=dialog] input[inputmode]', '300')
    await tap(page, chip)
    for (const [label, value] of Object.entries(figures)) await fill(page, label, value)
    await tap(page, /^add (expense|it anyway)/)
    if (await page.$('[role=dialog]')) await tap(page, /^add it anyway/)
    await noSheet(page)
    const e = await row(page, 'expenses', 'description', `Split ${mode}`)
    const of = (n) => Number(e?.expense_splits.find((x) => x.user_id.endsWith('00' + n))?.amount ?? 0)
    check(`${mode} split`, e?.split_mode === mode && want.every((v, i) => of(i + 1) === v), JSON.stringify(e?.expense_splits))
  }
  clean(page, 'splitting')
  await ctx.close()
})

step('itemise a pasted order', async () => {
  const { page, ctx } = await newPage({ mobile: true })
  await signIn(page)
  await go(page, FLAT)
  await sees(page, /Blinkit groceries/)
  await clickLabel(page, 'Add expense')
  await page.waitForSelector('[aria-label="Description"]')
  await tap(page, /receipt/)
  await tap(page, /paste the order text/)
  await page.type('[role=dialog] textarea', 'Onion 1 kg  ₹42\nAmul Butter 500 g  ₹258\nHandling Fee  ₹12')
  await tap(page, /^read it/)
  await tap(page, /use this split/)
  await tap(page, /^add expense/)
  await noSheet(page)
  const e = await page.evaluate(() => globalThis.__mock.expenses[0])
  check('a pasted order becomes an itemised expense', e.items?.length === 3 && Number(e.amount) === 312 && e.expense_splits.reduce((t, x) => t + Math.round(x.amount * 100), 0) === 31200, JSON.stringify([e.amount, e.items]))
  clean(page, 'scanning')
  await ctx.close()
})

step('settle up, undo, remind', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  await go(page, '/friends/00000000-0000-4000-8000-000000000002')
  await sees(page, /Ravi owes you/)
  await clickText(page, 'main button', /^remind$/)
  await sees(page, /Reminder sent/)
  check('a reminder is sent', true)
  await clickText(page, 'main button', /^settle up$/)
  await tap(page, /^record payment/)
  await page.waitForFunction(() => globalThis.__mock.settlements.length === 3, { timeout: 4000 })
  await sees(page, /settled up|square/)
  check('settling up in full clears the balance', true)
  await clickText(page, 'main button', /show \d+ settled/)
  await sleep(300)
  await clickText(page, 'main button', /^undo$/)
  await tap(page, /undo the payment/)
  await sees(page, /Ravi owes you/)
  check('and undoing it brings the balance back', true)
  clean(page, 'settling')
  await ctx.close()
})

step('payments wait for a yes, and say which group', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  const ravi = '00000000-0000-4000-8000-000000000002'
  const look = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

  // Ravi settles two groups at once.
  await page.evaluate((from_user) => {
    const m = globalThis.__mock
    const both = { from_user, to_user: '00000000-0000-4000-8000-000000000001', note: 'Settled up', settled_on: new Date().toISOString().slice(0, 10), created_by: from_user, created_at: new Date().toISOString(), confirmed_at: null, deleted_at: null }
    m.settlements.unshift(
      { id: '00000000-0000-4000-8000-000000009001', group_id: '00000000-0000-4000-8000-000000000101', amount: '300.00', ...both },
      { id: '00000000-0000-4000-8000-000000009002', group_id: null, amount: '200.00', ...both },
    )
  }, ravi)
  await look()
  await sees(page, /Ravi Kumar says they paid you/)
  check('a payment waiting for you shows on the home screen', true)
  const last = await page.evaluate(() => globalThis.__syncs.at(-1))
  check('and only what changed was fetched', !!last.since && last.rows === 2, JSON.stringify(last))
  await go(page, '/friends/' + ravi)
  await sees(page, /Flat 4B[\s\S]*300[\s\S]*Not in a group[\s\S]*200/)
  const owed = () => page.evaluate(() => document.querySelector('main section p.text-lg').textContent)
  const before = await owed()
  await clickText(page, 'main button', /^i got it$/)
  await sees(page, /Paid so far/)
  await page.waitForFunction((was) => document.querySelector('main section p.text-lg').textContent !== was, { timeout: 4000 }, before)
  check('confirming it moves the balance', true, before)
  await sees(page, /Ravi paid you[\s\S]*20,500[\s\S]*Flat 4B · 2 payments[\s\S]*20,300/)
  check('the total paid is broken down by group', true)
  await go(page, '/groups/00000000-0000-4000-8000-000000000101')
  await sees(page, /Balances\s+Totals/)
  await clickText(page, 'main button', /^balances$/)
  await sees(page, /Paid back here so far[\s\S]*Ravi Kumar paid you[\s\S]*20,300/)
  check('and the group shows only its own part', true)

  // I pay Kabir: nothing moves until they say so.
  const kabir = '/friends/00000000-0000-4000-8000-000000000004'
  await go(page, kabir)
  const owe = await owed()
  await clickText(page, 'main button', /^settle up$/)
  await tap(page, /^record payment/)
  await sees(page, /Waiting to be confirmed/)
  check('a payment I made does not count yet', (await owed()) === owe, owe)
  await clickText(page, 'main button', /^settle up$/)
  await sees(page, /Nothing outstanding/)
  check('and is not asked for twice', true)
  await page.keyboard.press('Escape')
  await noSheet(page)
  await clickText(page, 'main button', /^take it back$/)
  await page.waitForFunction(() => !/Waiting to be confirmed/.test(document.body.innerText), { timeout: 4000 })
  check('it can be taken back while it waits', (await owed()) === owe)

  // A row that vanishes without a trace must not leave a wrong balance.
  await page.evaluate(() => globalThis.__mock.expenses.splice(0, 1))
  await sleep(4100)
  await look()
  await page.waitForFunction(() => globalThis.__syncs.at(-1).since === null, { timeout: 4000 })
  check('a copy that does not add up is loaded again in full', true)
  clean(page, 'payments')
  await ctx.close()
})

step('errors: ours are shown, others are not, a crash is not a blank page', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  const throwAs = (message) => page.evaluate((message) => dispatchEvent(new ErrorEvent('error', { message })), message)
  await throwAs('Script error.')
  await sleep(300)
  check('another script failing in the page is not blamed on the app', !/something broke/i.test(await text(page)))
  await throwAs('boom')
  await sees(page, /Something broke: boom/)
  check('one of ours still is', true)
  await page.evaluate(() => {
    globalThis.__mock.expenses.push({ ...globalThis.__mock.expenses[0], id: '00000000-0000-4000-8000-000000009999', description: {} })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await go(page, '/groups/00000000-0000-4000-8000-000000000101')
  await sees(page, /This screen stopped working/)
  check('a screen that crashes says so, with a way back', true)
  await page.waitForFunction(() => globalThis.__mock.error_reports.length === 2, { timeout: 4000 })
  check('and is reported', true)
  await ctx.close()
})

step('groups, categories, trash, repeats', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  await go(page, '/groups')
  await sees(page, /Your groups/)
  await clickText(page, 'main button', /^new group$/)
  await page.type('[role=dialog] input', 'Office lunch')
  await tap(page, /create group/)
  await page.waitForFunction(() => /^\/groups\/./.test(location.pathname) && /Add people/.test(document.querySelector('main').innerText), { timeout: 5000 })
  await clickText(page, 'main button', /^add people$/)
  await tap(page, /Meera Iyer/)
  await tap(page, /add to group/)
  await noSheet(page)
  check('a group is made and somebody added', (await page.evaluate(() => { const g = globalThis.__mock.groups.find((x) => x.name === 'Office lunch'); return globalThis.__mock.group_members.filter((m) => m.group_id === g.id).length })) === 2)

  await go(page, '/categories')
  await sees(page, /Your own/)
  await clickText(page, 'main button', /^new$/)
  await page.type('[role=dialog] input[placeholder^="Bike"]', 'Tuition')
  await tap(page, /add category/)
  await sees(page, /Tuition/)
  check('a category is made', true)

  await go(page, '/trash')
  await sees(page, /Added by mistake/)
  await clickLabel(page, 'Restore Added by mistake')
  await page.waitForFunction(() => !globalThis.__mock.expenses.find((x) => x.description === 'Added by mistake').deleted_at, { timeout: 4000 })
  check('a deleted expense is restored', true)

  await go(page, FLAT)
  await sees(page, /Blinkit groceries/)
  await page.keyboard.press('n')
  await fill(page, 'Description', 'Gym December')
  await page.type('[role=dialog] input[inputmode]', '900')
  await tap(page, /^repeats/)
  await tap(page, /^start of every month/)
  await tap(page, /^add expense/)
  await noSheet(page)
  const rule = await page.waitForFunction(() => globalThis.__mock.recurring_expenses.find((r) => /^Gym/.test(r.description)), { timeout: 4000 }).then((h) => h.jsonValue())
  check('a repeating expense is set up for the 1st', rule.day_of_month === 1 && rule.next_run.endsWith('-01') && Number(rule.amount) === 900, JSON.stringify(rule))
  clean(page, 'groups and the rest')
  await ctx.close()
})

/* A bill whose amount changes: set up, reminded about, filled in, skipped ------- */
step('bills that change', async () => {
  const BILL = '00000000-0000-4000-8000-000000009100'
  const { page, ctx } = await newPage({ mobile: true })
  await signIn(page)
  await sees(page, /Waiting for an amount[\s\S]*Electricity[\s\S]*You and Ravi reminded/)
  check('a bill with no amount waits on Home', true)

  // Where a phone notification leads.
  await go(page, '/bill/' + BILL)
  await page.waitForSelector('[role=dialog] input[inputmode]', { timeout: 5000 })
  await sees(page, /Add the amount/)
  await sleep(400)
  check('the cursor is in the amount', await page.evaluate(() => document.activeElement?.inputMode === 'decimal' || document.activeElement?.hasAttribute('inputmode')))
  await page.keyboard.type('1800')
  await tap(page, /^add expense/)
  await noSheet(page)
  const made = await row(page, 'expenses', 'id', BILL)
  check('it becomes one expense, split as set up', !!made && Number(made.amount) === 1800 && made.expense_splits.length === 3 && made.payer_id.endsWith('02'), JSON.stringify(made))
  await page.waitForFunction(() => !/Waiting for an amount/.test(document.body.innerText), { timeout: 5000 })
  check('and stops waiting', true)
  await go(page, '/bill/' + BILL)
  await page.waitForFunction((id) => location.pathname === '/expense/' + id, { timeout: 5000 }, BILL)
  check('an old reminder then opens the expense', true)

  await go(page, '/recurring')
  await sees(page, /Rent/)
  await clickText(page, 'main button', /^add a bill that changes/)
  await page.waitForSelector('[role=dialog] input[placeholder=Electricity]', { timeout: 4000 })
  await sleep(400)
  await page.type('[role=dialog] input[placeholder=Electricity]', 'Water bill')
  // The 2nd of next month, whatever today is.
  const second = await page.$eval('[role=dialog] input[type=date]', (i) => {
    const [y, m] = i.min.split('-').map(Number)
    const v = `${m === 12 ? y + 1 : y}-${String((m % 12) + 1).padStart(2, '0')}-02`
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v)
    i.dispatchEvent(new Event('input', { bubbles: true }))
    return v
  })
  await clickLabel(page, 'Remind Ravi Kumar')
  await sees(page, /Ravi will be reminded|you and Ravi will be reminded|Ravi and you will be reminded/)
  await tap(page, /^set it up/)
  await noSheet(page)
  const rule = await row(page, 'recurring_expenses', 'description', 'Water bill')
  check('a bill for two people to fill in is set up with no amount', rule?.amount === null && rule.ask.length === 2 && rule.splits.length === 3 && rule.day_of_month === 2 && rule.next_run === second, JSON.stringify(rule))
  await sees(page, /Water bill[\s\S]*Asks for the amount/)

  // From the add form: this one has its amount, the next is asked for.
  await go(page, FLAT)
  await sees(page, /Blinkit groceries/)
  await page.keyboard.press('n')
  await fill(page, 'Description', 'Gas refill')
  await page.type('[role=dialog] input[inputmode]', '900')
  await tap(page, /^repeats/)
  await tap(page, /^start of every month/)
  await tap(page, /^next amount/)
  await clickText(page, '[role=dialog] [role=radio]', /^it changes each time/)
  await sees(page, /Remind every morning/)
  await tap(page, /^done/)
  await tap(page, /^add expense/)
  await noSheet(page)
  const gas = await page.waitForFunction(() => globalThis.__mock.recurring_expenses.find((r) => r.description === 'Gas refill'), { timeout: 4000 }).then((h) => h.jsonValue())
  check('one that repeats can ask from next time', gas.ask?.length === 1, JSON.stringify(gas))

  await page.evaluate((id) => {
    const b = globalThis.__mock.pending_bills[0]
    globalThis.__mock.pending_bills.push({ ...b, id, description: 'Internet', filled_at: null })
  }, BILL.replace('9100', '9101'))
  await page.reload({ waitUntil: 'networkidle0' })
  await ctx.close()

  // Skipping, offline filling: a fresh copy of the same data.
  const again = await newPage({ mobile: true })
  await signIn(again.page)
  await sees(again.page, /Waiting for an amount/)
  await clickText(again.page, 'main button', /^add the amount$/)
  await again.page.waitForSelector('[role=dialog] input[inputmode]', { timeout: 4000 })
  await sleep(400)
  await again.page.setOfflineMode(true)
  await again.page.keyboard.type('700')
  await tap(again.page, /^add expense/)
  await sees(again.page, /Saved on this device/)
  await again.page.waitForFunction(() => !/Waiting for an amount/.test(document.body.innerText), { timeout: 5000 })
  check('one filled in offline is not asked for again', true)
  await again.page.setOfflineMode(false)
  await again.page.waitForFunction((id) => globalThis.__mock.expenses.some((e) => e.id === id), { timeout: 8000 }, BILL)
  check('and is sent as that bill', true)
  await again.ctx.close()

  const third = await newPage({ mobile: true })
  await signIn(third.page)
  await go(third.page, FLAT)
  await sees(third.page, /Waiting for an amount/)
  await clickText(third.page, 'main button', /^skip$/)
  await sees(third.page, /Ravi is told/)
  await tap(third.page, /^skip this one/)
  await third.page.waitForFunction(() => !/Waiting for an amount/.test(document.body.innerText), { timeout: 5000 })
  check('one can be skipped', !!(await row(third.page, 'pending_bills', 'id', BILL)).skipped_at)
  clean(third.page, 'bills that change')
  await third.ctx.close()
})

/* The look: the torn bill is really drawn, and everything can be read. */
const contrasts = (page) =>
  page.evaluate(() => {
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
    const paint = (...layers) => {
      ctx.clearRect(0, 0, 1, 1)
      for (const c of layers) (ctx.fillStyle = c), ctx.fillRect(0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    }
    const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0)
    const ratio = (a, b) => (([hi, lo]) => (hi + 0.05) / (lo + 0.05))([light(a), light(b)].sort((x, y) => y - x))
    const low = []
    const read = (el, name, grounds, tinted) => {
      const css = getComputedStyle(el)
      const v = (k) => css.getPropertyValue(`--color-${k}`).trim()
      const say = (what, r) => r < 4.5 && low.push(`${name} ${what} ${r.toFixed(2)}`)
      for (const g of grounds) {
        for (const t of ['ink', 'ink-2', 'ink-3', 'brand-ink', 'good', 'bad']) say(`${t} on ${g}`, ratio(paint(v(t)), paint(v(g))))
        for (const [t, from] of tinted) say(`${t} on its tint over ${g}`, ratio(paint(v(t)), paint(v(g), `color-mix(in oklab, ${v(from)} 15%, transparent)`)))
      }
      say('on-brand on brand', ratio(paint(v('on-brand')), paint(v('brand'))))
    }
    read(document.documentElement, 'page', ['bg', 'bg-2', 'surface', 'surface-2'], [['brand-ink', 'brand'], ['good', 'good'], ['bad', 'bad'], ['warn', 'warn'], ['info', 'info']])
    read(document.querySelector('.bill'), 'bill', ['paper'], [])
    return low
  })

/* Long names, amounts in lakhs, the narrowest phone ---------------------------- */
step('worst case data', async () => {
  const { page, ctx } = await newPage({ mobile: true })
  await page.setViewport({ width: 320, height: 640, isMobile: true, hasTouch: true })
  await page.evaluateOnNewDocument(() => {
    sessionStorage.setItem('mock:signedin', '1')
    let state
    Object.defineProperty(globalThis, '__mock', {
      get: () => state,
      set(s) {
        state = s
        s.profiles[1].full_name = 'Aleksandra Wiśniewska-Kowalczyk'
        s.groups[0].name = 'Koramangala 4th Block Flat 4B Society Maintenance & Groceries'
        const e = s.expenses[0]
        e.amount = e.expense_payers[0].amount = '1284567.89'
        e.description = 'Security deposit and three months advance rent for the new flat'
        e.expense_splits.forEach((x, i) => (x.amount = i ? '428189.30' : '428189.29'))
        s.recurring_expenses[0].amount = '1284567.89'
        s.pending_bills[0].description = 'Electricity for the common areas, lift and water pump'
        s.settlements.unshift({ ...s.settlements[0], id: '00000000-0000-4000-8000-000000009001', amount: '123456.78', confirmed_at: null })
      },
    })
  })
  /** Amounts with their end cut off or outside the screen. A rail may scroll. */
  const cut = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.money, .money *')]
        .filter((e) => e.offsetParent && !e.closest('.rail'))
        .filter((e) => {
          const range = document.createRange()
          range.selectNodeContents(e)
          const r = range.getBoundingClientRect()
          if (r.right > innerWidth + 1) return true
          for (let box = e; box && box !== document.body; box = box.parentElement) if (getComputedStyle(box).overflowX === 'hidden' && r.right > box.getBoundingClientRect().right + 1) return true
          return false
        })
        .map((e) => e.textContent),
    )
  const RAVI = '/friends/00000000-0000-4000-8000-000000000002'
  for (const r of ['/', '/groups', FLAT, FLAT + '/settings', RAVI, '/expense/00000000-0000-4000-8000-000000000200', '/insights', '/recurring', '/admin']) {
    await page.goto(BASE + r, { waitUntil: 'networkidle0' })
    await sees(page, /₹/)
    const bad = await cut()
    check(`${r}: no amount is cut off at 320px`, !bad.length, bad.slice(0, 4).join(', '))
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    check(`${r}: no sideways scroll at 320px`, over <= 1, `${over}px`)
  }

  await page.goto(BASE + FLAT, { waitUntil: 'networkidle0' })
  await clickText(page, 'main button', /^Add expense$/)
  await page.waitForSelector('[role=dialog] input[aria-label=Description]')
  await sleep(400)
  await page.type('[role=dialog] input[aria-label=Description]', 'Gas')
  await page.keyboard.press('Enter')
  await page.keyboard.type('1284567.89')
  for (const mode of ['Exact', 'Percent']) {
    await clickText(page, '[role=dialog] button', new RegExp(`^${mode}$`))
    await sleep(150)
    const hidden = await page.$$eval('[role=dialog] input[aria-label*=" for "]', (els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.value))
    check(`${mode}: each person’s figure fits its box`, !hidden.length, hidden.join(', '))
  }
  check('three equal percentages add up to 100', /Adds up/.test(await page.$eval('[role=dialog]', (d) => d.innerText)))
  clean(page, 'worst case data')
  await ctx.close()
})

step('the look', async () => {
  const built = readdirSync(join(ROOT, 'assets')).filter((f) => /\.(css|js)$/.test(f)).map((f) => readFileSync(join(ROOT, 'assets', f), 'utf8')).join('\n')
  const old = ['#7c6cff', '#c056ff', '#5b4cf0', '#b9b0ff', '124 108 255', '192 86 255', 'aurora'].filter((x) => built.toLowerCase().includes(x))
  check('nothing of the old purple is left in the build', !old.length, old.join(', '))

  const { page, ctx } = await newPage()
  await signIn(page)
  for (const theme of ['dark', 'light']) {
    if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== theme) await clickLabel(page, theme === 'light' ? 'Light theme' : 'Dark theme')
    await page.waitForFunction((t) => document.documentElement.dataset.theme === t, {}, theme)
    const low = await contrasts(page)
    check(`${theme}: every text colour can be read`, !low.length, low.join('; '))

    // A mask that fails to load hides the whole bill, and its text would still
    // be found in the page. So look at the pixels.
    const loads = await page.evaluate(async () => {
      const src = getComputedStyle(document.querySelector('.bill')).maskImage.match(/url\("(.+)"\)/)?.[1]
      const img = new Image()
      img.src = src ?? ''
      await img.decode().catch(() => {})
      return img.naturalWidth
    })
    check(`${theme}: the torn edge is a picture that loads`, loads > 0, String(loads))
    const box = await page.$eval('.bill', (b) => (({ x, y, width, height }) => ({ x: Math.ceil(x), y: Math.ceil(y), width: Math.floor(width), height: Math.floor(height) }))(b.getBoundingClientRect()))
    const shot = await page.screenshot({ clip: box, encoding: 'base64' })
    const seen = await page.evaluate(async (shot) => {
      const img = new Image()
      img.src = `data:image/png;base64,${shot}`
      await img.decode()
      const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height })
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const near = (x, y, css) => {
        const d = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')
        d.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(css).trim()
        d.fillRect(0, 0, 1, 1)
        const [a, b] = [ctx.getImageData(x, y, 1, 1).data, d.getImageData(0, 0, 1, 1).data]
        return [0, 1, 2].every((i) => Math.abs(a[i] - b[i]) < 6)
      }
      const row = Array.from({ length: img.width - 40 }, (_, i) => i + 20)
      const edge = img.height - 5
      return { body: near(8, Math.round(img.height / 2), '--color-paper'), paper: row.filter((x) => near(x, edge, '--color-paper')).length, page: row.filter((x) => near(x, edge, '--color-bg')).length }
    }, shot)
    check(`${theme}: the bill is paper with a torn lower edge`, seen.body && seen.paper > 40 && seen.page > 40, JSON.stringify(seen))
  }

  const GOA = '/groups/' + (await page.evaluate(() => globalThis.__mock.groups.find((g) => g.name === 'Goa trip').id))
  await go(page, GOA)
  await sees(page, /Goa trip/)
  await page.waitForSelector('main section.card img', { timeout: 4000 })
  const cover = await page.$eval('main section.card img', (img) => {
    const [i, s] = [img.getBoundingClientRect(), img.closest('section').getBoundingClientRect()]
    return { inside: i.left >= s.left - 1 && i.right <= s.right + 1 && i.top >= s.top - 1 && i.bottom <= s.bottom + 1, title: getComputedStyle(img.closest('section').querySelector('h1')).color, x: s.left, y: s.top, width: s.width }
  })
  check('a cover photo stays inside the group header, under white text', cover.inside && cover.title === 'rgb(255, 255, 255)', JSON.stringify(cover))
  // Behind the card's own background it would have the same box, so look.
  const strip = await page.screenshot({ clip: { x: Math.round(cover.x + cover.width / 2), y: Math.round(cover.y + 10), width: 4, height: 4 }, encoding: 'base64' })
  const [r, g, b] = await page.evaluate(async (strip) => {
    const img = new Image()
    img.src = `data:image/png;base64,${strip}`
    await img.decode()
    const ctx = Object.assign(document.createElement('canvas'), { width: 4, height: 4 }).getContext('2d')
    ctx.drawImage(img, 0, 0)
    return [...ctx.getImageData(1, 1, 1, 1).data]
  }, strip)
  check('and it is really seen, darkened', b > r + 40 && b < 180, `${r},${g},${b}`)
  await go(page, FLAT)
  await sees(page, /Blinkit groceries/)
  const plain = await page.$eval('main section.card h1', (h) => getComputedStyle(h).color)
  check('without a cover the text is ink', plain !== 'rgb(255, 255, 255)', plain)
  await go(page, '/insights')
  await page.waitForSelector('[data-bar]', { timeout: 4000 })
  const bars = await page.$$eval('[data-bar]', (els) => els.map((e) => [Number(e.dataset.bar), e.getBoundingClientRect().height]).filter(([v]) => v > 0))
  const tallest = bars.reduce((a, b) => (b[0] > a[0] ? b : a))
  check('each month’s bar is as tall as its figure says', bars.length > 2 && bars.every(([v, h]) => Math.abs(h / tallest[1] - v / tallest[0]) < 0.02), JSON.stringify(bars))
  clean(page, 'the look')
  await ctx.close()

  const phone = await newPage({ mobile: true })
  await signIn(phone.page)
  await go(phone.page, FLAT)
  await sees(phone.page, /Blinkit groceries/)
  const paid = await phone.page.evaluate(() => {
    const row = [...document.querySelectorAll('main button')].find((b) => b.innerText.trim() === 'Undo')?.closest('.flex.items-center')
    const name = [...(row?.querySelectorAll('span') ?? [])].find((e) => e.textContent === 'Ravi Kumar paid you')
    return name ? { cut: name.scrollHeight > name.clientHeight + 1 || name.scrollWidth > name.clientWidth + 1 } : null
  })
  check('a payment you can undo shows who paid, in full, on a phone', paid?.cut === false, JSON.stringify(paid))
  await phone.ctx.close()
})

await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (parts.length) await parts.shift()()
  }),
)
await browser.close()
server.close()
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
