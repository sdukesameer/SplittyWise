/* Talking to the receipt reader. The pictures are sent to be read and are not
   stored; what gets saved is the list of items. */

import { prepareImage } from '@/lib/image'
import { supabase } from '@/lib/supabase'
import type { ReceiptRow } from '@/domain/receipt'

const URL = '/.netlify/functions/scan'
export const MAX_SHOTS = 5

interface Tried {
  id?: string
  label?: string
  error?: string
}
interface Body {
  rows?: ReceiptRow[]
  by?: string
  ocr?: boolean
  tried?: Tried[]
  retryInMs?: number
  error?: string
  fallback?: boolean
}

export type ScanResult =
  | { kind: 'rows'; rows: ReceiptRow[]; by: string; ocr: boolean }
  /** Every reader was tried and none of them could. */
  | { kind: 'busy'; message: string; tried: Tried[]; retryInMs: number }
  | { kind: 'unconfigured' }

/** Whether this site has a reader at all; null when it could not be asked. */
export async function readerReady(): Promise<boolean | null> {
  try {
    const res = await fetch(URL)
    if (!res.ok) return false
    return !!((await res.json()) as { ready?: boolean }).ready
  } catch {
    return null
  }
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read that image.'))
    reader.onload = () => {
      const s = String(reader.result ?? '')
      resolve(s.slice(s.indexOf(',') + 1))
    }
    reader.readAsDataURL(blob)
  })
}

export async function readImages(files: File[], say: (text: string) => void): Promise<ScanResult> {
  const images: { mime: string; data: string }[] = []
  for (const file of files.slice(0, MAX_SHOTS)) {
    // Capped on width: a receipt is tall and narrow, and the text is as wide
    // as the picture.
    images.push({ mime: 'image/jpeg', data: await base64(await prepareImage(file, { maxWidth: 1100, maxBytes: 900 * 1024 })) })
  }
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  const ask = async (engine?: 'ocr') => {
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(engine ? { images, engine } : { images }),
    })
    return { res, body: (await res.json().catch(() => ({}))) as Body }
  }

  let { res, body } = await ask()
  if (res.status === 501 || res.status === 404) return { kind: 'unconfigured' }

  // Every model failed and the site has plain text recognition: ask for it in
  // a request of its own, so it gets the whole time budget.
  if (!res.ok && body.fallback && body.ocr) {
    say('The AI readers are busy. Trying text recognition.')
    const ocr = await ask('ocr')
    if (ocr.res.ok) ({ res, body } = ocr)
    else body = { ...body, tried: [...(body.tried ?? []), ...(ocr.body.tried ?? [])] }
  }
  if (!res.ok) {
    if (!body.fallback) throw new Error(body.error || 'The reader could not read that.')
    return { kind: 'busy', message: body.error || 'The reader could not be used just now.', tried: body.tried ?? [], retryInMs: Number(body.retryInMs) || 0 }
  }
  if (!body.rows?.length) return { kind: 'busy', message: 'No reader could find anything in those pictures.', tried: body.tried ?? [], retryInMs: 0 }
  return { kind: 'rows', rows: body.rows, by: body.by ?? '', ocr: !!body.ocr }
}
