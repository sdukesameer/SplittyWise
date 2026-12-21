// ---------------------------------------------------------------------------
//  Receipt text — the exact, offline reader for pasted order text, and the
//  itemised split it feeds
//
//  Scanned screenshots are read by a vision model on the server; this parser
//  survives because the paste path still needs it: pasted order text is
//  read exactly, with no model and no network. No image is stored; what gets
//  saved is the itemisation and a note.
// ---------------------------------------------------------------------------

import { money } from './money'
import { prorate, splitEqually } from './splits'
import type { Paise, Uuid } from './types'

/* ======================= line classification ======================= */

// Rows that are never items: order metadata, totals, savings banners.
const NOISE = new RegExp(
  [
    '^(sub\\s*)?total', '^grand\\s*total', '^to\\s*pay', '^amount\\s*payable',
    '^payable', '^bill\\s*(total|details)', '^item\\s*total', '^order\\s*(id|no|summary)',
    '^invoice', '^gst\\s*(no|in)', '^address', '^deliver(ed|y)\\s*(to|in|by)',
    '^arriv', '^eta\\b', '^paid\\s*(via|using)', '^payment', '^thank',
    '^you\\s*sav', '^sav(ed|ings)', '^discount', '^coupon', '^promo',
    '^mrp\\b', '^cart\\s*total', '^grand\\b', '^\\W*$',
    // Screenshot chrome. A phone screenshot of an order carries the app's
    // header and footer and the phone's own status bar, and every one of
    // those lines ends in a number that is not an amount.
    '^order\\s*[#:]', '^order\\s*(again|details|placed)', '^\\d+\\s*items?\\b',
    '^items?\\s*in\\s*order', '^(get|need)\\s*help', '^rate\\s*(order|us)',
    '^repeat\\s*order', '^track\\s*order', '^view\\s*(invoice|bill|details)',
    '^download\\s*invoice', '^\\d{1,2}:\\d{2}\\s*(am|pm)?\\b',
    '^\\d+(\\.\\d+)?\\s*(kb|mb)/s\\b', '^delivered\\b', '^refund',
  ].join('|'),
  'i',
)

// Rows that are charges rather than things anyone ordered. These get
// prorated across whoever ordered, by the size of their share.
const FEE = new RegExp(
  [
    'handling', 'delivery\\s*(fee|charge|partner)', 'platform\\s*fee',
    'small\\s*cart', 'surge', 'rain\\s*fee', 'packaging', 'packing',
    'convenience', '\\btip\\b', '\\bgst\\b', '\\btax(es)?\\b',
    'service\\s*(charge|fee)', 'cgst', 'sgst', 'round\\s*off',
  ].join('|'),
  'i',
)

// Units that follow a number, so "500 g" is a weight and not ₹500.
const UNIT_AFTER = /^(g|gm|gms|kg|kgs|ml|l|ltr|litre|pc|pcs|piece|pieces|pack|packs|nos?|units?|dozen|combo|sachet|bottle|can|box|bag)\b/i

// The same words, plus the filler around them, for deciding whether a line
// is *only* a size — "1 pc • 1 unit", "250 - 275 g • 2 units".
const SIZE_WORD = /^(g|gm|gms|kg|kgs|ml|l|ltr|litre|lit|pc|pcs|piece|pieces|pack|packs|packet|no|nos|unit|units|dozen|combo|sachet|bottle|can|box|bag|approx|each|of|per|x|gram|grams|kilo|kilos|litres|liters)$/i

// Zepto, Blinkit and Instamart all print the size on its own row beneath
// the item, with the struck-out MRP beside it. That row is not an item and
// its amount is not what anybody paid.
function isDescriptor(name: string): boolean {
  const words = String(name).split(/\s+/).filter(Boolean)
  if (!words.length) return false
  let sawSize = false
  for (let i = 0; i < words.length; i++) {
    const w = words[i].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
    if (!w) continue
    if (/^\d+(\.\d+)?$/.test(w)) continue
    if (SIZE_WORD.test(w)) {
      sawSize = true
      continue
    }
    const glued = w.match(/^(\d+(?:\.\d+)?)([A-Za-z]+)$/) // "275g"
    if (glued && SIZE_WORD.test(glued[2])) {
      sawSize = true
      continue
    }
    return false
  }
  return sawSize
}

/* ======================= the missing rupee ========================= */

// OCR's English model has never been shown a ₹, so it substitutes whatever
// glyph it thinks is closest — and it is perfectly consistent about it
// within one screenshot. On a Blinkit order it reads every ₹ as a "2",
// which silently turns ₹35 into 235 and a ₹469 basket into ₹53,727.
//
// Nothing in the line itself can tell 235 from ₹35. The whole document can:
// if not one real currency mark survived anywhere, and every amount in the
// right-hand column carries the same leading character, and that character
// is one a ₹ plausibly collapses into — then that character IS the ₹.
const MISREAD = /^[2356789zZsS$%?!|*&€¥£RrFfTtEe\]}"']$/
const REAL_MARK = /₹|₨|\brs\.?\s*\d|\binr\b/i

// Only the amount column counts as evidence: one stray character, then at
// least two digits, at the end of a line. A genuine bare "45" is one digit
// after its first, so it never votes.
const COLUMN = /(?:^|\s)(\S)(\d\d[\d,]*(?:\.\d{1,2})?)\s*$/

function escapeRe(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The character standing in for ₹ throughout these lines, or null. */
export function detectRupeeGlyph(lines: readonly string[]): string | null {
  if (lines.some((l) => REAL_MARK.test(l))) return null
  let glyph: string | null = null
  let votes = 0
  for (let i = 0; i < lines.length; i++) {
    if (NOISE.test(lines[i])) continue
    const m = lines[i].match(COLUMN)
    if (!m) continue
    if (!MISREAD.test(m[1])) return null // one dissenter is enough
    if (glyph === null) glyph = m[1]
    else if (glyph !== m[1]) return null
    votes++
  }
  return votes >= 4 ? glyph : null
}

// Rewrite only the run of amounts at the end of a line, so a "200 g" in
// the middle of a name is left alone while a struck MRP sitting beside the
// payable amount is not.
function restoreRupees(lines: readonly string[], glyph: string): string[] {
  const g = escapeRe(glyph)
  const tail = new RegExp('((?:(?:^|\\s)' + g + '\\d\\d[\\d,]*(?:\\.\\d{1,2})?)+)\\s*$')
  const one = new RegExp('(^|\\s)' + g + '(\\d)', 'g')
  return lines.map((l) => l.replace(tail, (run) => run.replace(one, '$1₹$2')))
}

/* ======================= prices and quantities ====================== */

function pricesIn(line: string): Paise[] {
  const found: Paise[] = []

  // Anchored to a currency mark — the most reliable signal. OCR renders ₹
  // variously as ₹, ₨, Rs, INR, or a stray R.
  const anchored = /(?:₹|₨|rs\.?|inr|r5)\s*([\d,]+(?:\.\d{1,2})?)/gi
  let m: RegExpExecArray | null
  while ((m = anchored.exec(line)) !== null) {
    const v = toPaiseStrict(m[1])
    if (v !== null) found.push(v)
  }
  if (found.length) return found

  // Otherwise a bare number at the very end of the line is the amount
  // column — unless it is welded to letters, which makes it a reference
  // rather than an amount. "Order #HGTKKOIU49669" is not ₹49,669. A single
  // letter in front is fine: that is a ₹ the reader did not recognise.
  const trailing = line.match(/(\S*?)([\d,]+(?:\.\d{1,2})?)\s*$/)
  if (trailing && !/[A-Za-z]{2}|#/.test(trailing[1]) && !/^[xX×]$/.test(trailing[1])) {
    const v = toPaiseStrict(trailing[2])
    if (v !== null) found.push(v)
  }
  return found
}

// A discounted row carries two amounts: what it cost, and the struck-out
// MRP. Which comes first depends on the app — Blinkit puts the payable
// above the MRP, Swiggy after it — but the payable is always the smaller
// of the two. A line doing arithmetic ("2 x 50 = 100") is left alone.
function pickPrice(prices: readonly Paise[], line: string): Paise {
  if (prices.length === 2 && !/\d\s*[x×@=]\s*[\d₹]/i.test(line)) {
    return Math.min(prices[0], prices[1])
  }
  return prices[prices.length - 1]
}

function toPaiseStrict(text: string): Paise | null {
  const cleaned = String(text).replace(/,/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null
  const n = parseFloat(cleaned)
  // Guard against OCR turning a barcode into a price.
  if (!isFinite(n) || n <= 0 || n > 500000) return null
  return Math.round(n * 100)
}

// "12 x 70 g" is a pack size; "x2" is how many were ordered. Telling them
// apart is the whole difficulty: a count is never followed by a unit, and
// an "N x" count is never followed by another number.
function quantityCandidates(line: string): { n: number; at: number; form: 'after' | 'before' }[] {
  const found: { n: number; at: number; form: 'after' | 'before' }[] = []

  // "x2" — the near-universal marker, so it wins.
  const after = /(?:^|\s)x\s*(\d{1,2})(?=\s|$)/gi
  let m: RegExpExecArray | null
  while ((m = after.exec(line)) !== null) {
    const rest = line.slice(m.index + m[0].length).trim()
    if (UNIT_AFTER.test(rest)) continue // "x 70 g" is a pack size
    found.push({ n: parseInt(m[1], 10), at: m.index, form: 'after' })
  }
  if (found.length) return found

  // "2 x Dairy Milk" — only when what follows is neither a unit nor
  // another number, which is what "12 x 70 g" looks like.
  const before = /(?:^|\s)(\d{1,2})\s*x(?=\s|$)/gi
  while ((m = before.exec(line)) !== null) {
    const rest = line.slice(m.index + m[0].length).trim()
    if (UNIT_AFTER.test(rest) || /^\d/.test(rest)) continue
    found.push({ n: parseInt(m[1], 10), at: m.index, form: 'before' })
  }
  return found
}

function quantityIn(line: string): number {
  const candidates = quantityCandidates(line)
  if (candidates.length) {
    const q = candidates[candidates.length - 1].n
    if (q >= 1 && q <= 99) return q
  }

  const m =
    line.match(/\bqty\.?\s*[:-]?\s*(\d{1,2})\b/i) ||
    line.match(/(?:^|\s)(\d{1,2})\s*units?\b/i) ||
    line.match(/\((\d{1,2})\)\s*$/)
  if (!m) return 1
  const q = parseInt(m[1], 10)
  return q >= 1 && q <= 99 ? q : 1
}

// The item thumbnail in a Zepto or Blinkit screenshot is read as a short
// run of nonsense to the left of the name: "& Bottle Gourd", "t3 Baby
// Apple Shimla", "© ..& Tomato Local". Everything before the first real
// word goes, as long as a real name is left behind.
function stripLeadingJunk(name: string): string {
  const words = name.split(' ')
  let i = 0
  while (i < words.length - 1 && !/^[A-Za-z]{3,}/.test(words[i])) i++
  const rest = words.slice(i).join(' ')
  return /[A-Za-z]{3}/.test(rest) ? rest : name
}

function bareName(text: string): string {
  return (
    text
      // Currency-marked amounts first.
      .replace(/(?:₹|₨|rs\.?|inr|r5)\s*[\d,]+(?:\.\d{1,2})?/gi, ' ')
      // Then the quantity — BEFORE the trailing-number pass, which would
      // otherwise eat the digits of "x2" and leave a stray "x" behind. Only
      // a real count is removed, so "12 x 70 g" stays in the name.
      .replace(/(?:^|\s)x\s*\d{1,2}(?=\s|$)/gi, (match: string, offset: number, whole: string) => {
        const rest = whole.slice(offset + match.length).trim()
        return UNIT_AFTER.test(rest) ? match : ' '
      })
      .replace(/(?:^|\s)\d{1,2}\s*x(?=\s|$)/gi, (match: string, offset: number, whole: string) => {
        const rest = whole.slice(offset + match.length).trim()
        return UNIT_AFTER.test(rest) || /^\d/.test(rest) ? match : ' '
      })
      .replace(/\bqty\.?\s*[:-]?\s*\d{1,2}\b/gi, ' ')
      .replace(/\(\d{1,2}\)\s*$/, ' ')
      // Finally a bare amount sitting in the last column.
      .replace(/([\d,]+(?:\.\d{1,2})?)\s*$/, ' ')
      .replace(/[|•·>«»]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s\-–—.,:]+|[\s\-–—.,:]+$/g, '')
      .trim()
  )
}

function cleanName(text: string): string {
  return stripLeadingJunk(bareName(text))
}

/* ======================= the parser ================================= */

export type ReceiptKind = 'item' | 'fee'

export interface ReceiptRow {
  name: string
  qty: number
  totalPaise: Paise
  kind: ReceiptKind
}

export interface ParsedReceipt {
  /** Items first, then fees, each in the order found. */
  rows: ReceiptRow[]
  /** How many exact duplicates were folded away. */
  merged: number
  skipped: number
  /** The character that stood in for ₹, when the reader lost it. */
  glyph: string | null
}

export function parseReceipt(text: string | null | undefined): ParsedReceipt {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)

  // Put the rupee sign back before anything is read, if the reader lost it.
  const glyph = detectRupeeGlyph(lines)
  const readable = glyph ? restoreRupees(lines, glyph) : lines

  const rows: ReceiptRow[] = []
  let pending: string[] = [] // name fragments awaiting a price on a later line
  let skipped = 0

  function push(name: string, qty: number, totalPaise: Paise | null): number {
    const nice = cleanName(name)
    if (!nice || totalPaise == null) return -1
    rows.push({
      name: nice,
      qty,
      totalPaise,
      kind: FEE.test(nice) ? 'fee' : 'item',
    })
    return rows.length - 1
  }

  function flushPending(totalPaise: Paise | null, qtyHint?: number): boolean {
    const name = cleanName(pending.join(' '))
    pending = []
    if (!name) return false
    push(name, qtyHint || quantityIn(name), totalPaise)
    return true
  }

  // A long product name wraps, and the half that spills onto the next line
  // lands beside the struck-out MRP: "Ganesh Whole Wheat Chakki Pure Atta |"
  // then "No Maida  ₹56". Without this that ₹56 becomes a "Maida" nobody
  // bought. The separator left hanging at the wrap is what gives it away.
  const WRAP_END = /[|/&]\s*$/
  let continueInto = -1

  function looksLikeContinuation(name: string): boolean {
    const words = name.split(' ').filter(Boolean)
    return words.length > 0 && words.length <= 4 && !/\d/.test(name)
  }

  readable.forEach((line) => {
    if (NOISE.test(line)) {
      // A noise line also breaks any half-built item.
      if (pending.length) {
        pending = []
        skipped++
      }
      skipped++
      return
    }

    const prices = pricesIn(line)
    const base = bareName(line)

    if (continueInto > -1) {
      const carry = continueInto
      continueInto = -1
      if (!pending.length && looksLikeContinuation(base)) {
        rows[carry].name = cleanName(rows[carry].name + ' ' + base)
        rows[carry].kind = FEE.test(rows[carry].name) ? 'fee' : 'item'
        skipped++ // its amount was the MRP, not a price
        return
      }
    }

    // Whether anything survives once currency markers and amounts are
    // stripped. "Rs 38" and "₹42" leave nothing, so they are price-only
    // lines; "500 g" leaves a weight, so it belongs to the name above it.
    const named = base.length > 0

    if (prices.length && named) {
      const amount = pickPrice(prices, line)

      // A size row carrying an amount — "1 pc • 1 unit  ₹99". If a name is
      // still waiting then this is its size and its price. If not, the item
      // above already took its price and this is the struck-out MRP printed
      // underneath it, which nobody paid.
      if (isDescriptor(base)) {
        if (pending.length) {
          pending.push(base)
          flushPending(amount)
        } else skipped++
        return
      }

      // Name and amount on the same line — the common case.
      if (pending.length) flushPending(null)
      const at = push(line, quantityIn(line), amount)
      if (at > -1 && WRAP_END.test(line.replace(/(?:₹|₨|rs\.?|inr|r5)?\s*[\d,]+(?:\.\d{1,2})?\s*$/i, ''))) {
        continueInto = at
      }
      return
    }

    if (prices.length && !named) {
      // A price on its own line, belonging to the name above it — which is
      // how Zepto and Blinkit lay their rows out.
      if (!flushPending(pickPrice(prices, line))) skipped++
      return
    }

    if (named) {
      // A name, or a weight line under one. Hold it.
      pending.push(line)
      // Never let a runaway block of prose become one giant item name.
      if (pending.length > 3) {
        pending.shift()
        skipped++
      }
      return
    }

    skipped++
  })

  if (pending.length) skipped++

  // Fold away exact repeats: the same thing at the same price twice is
  // almost always the screenshot showing a row twice, not a double order.
  const seen = new Set<string>()
  const deduped: ReceiptRow[] = []
  let merged = 0
  rows.forEach((r) => {
    const key = r.name.toLowerCase() + '|' + r.qty + '|' + r.totalPaise
    if (seen.has(key)) {
      merged++
      return
    }
    seen.add(key)
    deduped.push(r)
  })

  // Fees last, in the order they were found.
  const items = deduped.filter((r) => r.kind === 'item')
  const fees = deduped.filter((r) => r.kind === 'fee')

  return { rows: items.concat(fees), merged, skipped, glyph }
}

/* ======================= itemised split ============================ */

export interface ItemisedRow {
  name: string
  qty?: number
  totalPaise: Paise
  kind: ReceiptKind
  /** Who shares this item; ignored for fees. */
  who?: readonly Uuid[]
}

export interface ItemisedSplit {
  totals: Record<Uuid, Paise>
  subtotal: Record<Uuid, Paise>
  itemsTotal: Paise
  feesTotal: Paise
  grandTotal: Paise
}

/**
 * Turn item rows plus per-row participants into exact per-person totals.
 * Item rows split equally among the people ticked on that row. Fee rows are
 * prorated across everyone by the size of their item subtotal, so whoever
 * ordered 15% of the basket carries 15% of the handling fee.
 */
export function itemisedSplit(rows: readonly ItemisedRow[], allParticipants: readonly Uuid[]): ItemisedSplit {
  const subtotal: Record<Uuid, Paise> = {}
  allParticipants.forEach((id) => {
    subtotal[id] = 0
  })

  let itemsTotal = 0
  let feesTotal = 0

  rows.forEach((r) => {
    if (r.kind === 'fee') {
      feesTotal += r.totalPaise
      return
    }
    const who = (r.who || []).filter((id) => subtotal[id] !== undefined)
    if (!who.length) return
    itemsTotal += r.totalPaise
    const parts = splitEqually(r.totalPaise, who.length)
    who.forEach((id, i) => {
      subtotal[id] += parts[i]
    })
  })

  const totals: Record<Uuid, Paise> = {}
  allParticipants.forEach((id) => {
    totals[id] = subtotal[id]
  })

  if (feesTotal > 0) {
    // Prorate against item subtotals; if nothing was assigned, split even.
    const feeShare = prorate(feesTotal, subtotal)
    Object.keys(feeShare).forEach((id) => {
      totals[id] += feeShare[id]
    })
  }

  return {
    totals,
    subtotal,
    itemsTotal,
    feesTotal,
    grandTotal: itemsTotal + feesTotal,
  }
}

/** A human-readable record of how it was carved up, saved as the note. */
export function itemisedNote(rows: readonly ItemisedRow[], nameOf: (id: Uuid) => string): string {
  const parts: string[] = []
  rows.forEach((r) => {
    if (r.kind === 'fee') {
      parts.push(r.name + ' ' + money(r.totalPaise) + ' (shared by order size)')
      return
    }
    const who = r.who || []
    const label = who.length ? who.map(nameOf).join(', ') : 'nobody'
    parts.push(r.name + ((r.qty ?? 1) > 1 ? ' ×' + r.qty : '') + ' ' + money(r.totalPaise) + ' (' + label + ')')
  })
  return 'Itemised — ' + parts.join('; ')
}
