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
import { existsSync, readFileSync, statSync } from 'node:fs'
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
const sees = (page, re) => page.waitForFunction((src) => new RegExp(src, 'i').test(document.body.innerText), { timeout: 6000 }, re.source)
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

async function step(name, fn) {
  try {
    await fn()
  } catch (e) {
    check(name, false, e.message)
  }
}

console.log(`e2e against ${BASE}`)

/* 1. Signing in ------------------------------------------------------------ */
await step('sign in', async () => {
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

/* 2. Adding an expense changes the balance, and markup stays text ------------- */
await step('add an expense', async () => {
  const { page, ctx } = await newPage()
  await signIn(page)
  const net = () => page.evaluate(() => document.querySelector('.aurora .num, .aurora [data-money]')?.textContent ?? document.querySelector('.aurora').innerText)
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
await step('offline', async () => {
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

/* 4. Repeating expenses and settings are written ------------------------------- */
await step('recurring + settings', async () => {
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
  await step(`routes ${where}`, async () => {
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
await step('admin tabs', async () => {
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

await step('search, shortcuts and links', async () => {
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

await browser.close()
server.close()
console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
