/* "Chai forty rupees" is faster than a keyboard with one hand holding a cup.
   Where the browser cannot listen, the button does not appear. */

import { parseSpokenAmount, stripSpokenAmount } from '@/domain/voice'
import type { Paise } from '@/domain/types'

interface Recognition {
  lang: string
  interimResults: boolean
  maxAlternatives: number
  continuous: boolean
  onresult: ((e: { results: { [i: number]: { [i: number]: { transcript: string } } } }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}
type Ctor = new () => Recognition

const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor }
const Impl = w.SpeechRecognition ?? w.webkitSpeechRecognition
export const voiceAvailable = !!Impl

/** Said back to the person too: a silent wrong guess is worse than an obvious one. */
export interface Heard {
  said: string
  description: string
  amountPaise: Paise | null
}

const WHY: Record<string, string> = {
  'not-allowed': 'Microphone access was refused.',
  'service-not-allowed': 'Microphone access was refused.',
  'no-speech': 'Did not hear anything.',
  'audio-capture': 'No microphone available.',
}

/** Resolves null when it was stopped. The returned function stops it. */
export function listen(): { heard: Promise<Heard | null>; stop: () => void } {
  if (!Impl) return { heard: Promise.reject(new Error('This browser cannot listen')), stop: () => undefined }
  const rec = new Impl()
  rec.lang = 'en-IN'
  rec.interimResults = false
  rec.maxAlternatives = 1
  rec.continuous = false
  const heard = new Promise<Heard | null>((resolve, reject) => {
    rec.onresult = (e) => {
      const said = (e.results[0]?.[0]?.transcript ?? '').trim()
      if (!said) return reject(new Error('Did not catch that'))
      resolve({ said, description: stripSpokenAmount(said), amountPaise: parseSpokenAmount(said) })
    }
    rec.onerror = (e) => (e.error === 'aborted' ? resolve(null) : reject(new Error(WHY[e.error] ?? 'Could not listen')))
    rec.onend = () => resolve(null)
    try {
      rec.start()
    } catch {
      reject(new Error('Could not start listening'))
    }
  })
  return { heard, stop: () => rec.stop() }
}
