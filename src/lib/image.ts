/* Squeezes a picture under a hard byte cap before it leaves the device.
   Compressed rather than refused: telling someone their photo is too big is
   useless when every photo they own is too big. */

export const IMAGE_CAP_BYTES = 100 * 1024

interface Options {
  maxBytes?: number
  /** Longest side, for ordinary pictures. */
  maxDim?: number
  /** Cap the width and let the height run: a receipt is tall and narrow, and
   *  fitting its longest side would squeeze the text to nothing. */
  maxWidth?: number
  /** Centre-crop, so an avatar is never squashed. */
  square?: boolean
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('That file is not an image the browser can read.'))
    }
    img.src = url
  })
}

export async function prepareImage(file: Blob, opts: Options = {}): Promise<Blob> {
  const maxBytes = opts.maxBytes ?? IMAGE_CAP_BYTES
  if (!file.type.startsWith('image/')) throw new Error('Pick an image file.')

  const img = await loadImage(file)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot resize images.')

  const w = img.naturalWidth
  const h = img.naturalHeight
  let shrink = 1

  // Quality first, dimensions second: at the size these are shown, quality
  // costs far less to the eye.
  for (let attempt = 0; attempt < 4; attempt++) {
    if (opts.square) {
      const side = Math.min(w, h)
      canvas.width = canvas.height = Math.max(1, Math.round(Math.min(side, opts.maxDim ?? 640) * shrink))
      ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, canvas.width, canvas.height)
    } else {
      const fit = opts.maxWidth ? opts.maxWidth / w : (opts.maxDim ?? 640) / Math.max(w, h)
      const scale = Math.min(1, fit) * shrink
      canvas.width = Math.max(1, Math.round(w * scale))
      canvas.height = Math.max(1, Math.round(h * scale))
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    }
    for (const quality of [0.82, 0.7, 0.58, 0.45, 0.34]) {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality))
      if (!blob) throw new Error('This browser cannot encode images.')
      if (blob.size <= maxBytes) return blob
    }
    shrink *= 0.7
  }
  throw new Error(`Could not get that picture under ${Math.round(maxBytes / 1024)} KB. Try a simpler image.`)
}

export const readableSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'
