import type { Box } from './scanner'

export type Annotation = {
  box: Box
  label: string
  result: 'match' | 'mismatch' | 'unverified'
}

// Coordinates are relative to the media element's content box. Cover can extend past it.
export function mapSourceBox(
  box: Box,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
  fit: 'cover' | 'contain',
): Box {
  if (Math.min(sourceWidth, sourceHeight, targetWidth, targetHeight) <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 }
  }

  const fitScale = fit === 'cover' ? Math.max : Math.min
  const scale = fitScale(targetWidth / sourceWidth, targetHeight / sourceHeight)
  const width = sourceWidth * scale
  const height = sourceHeight * scale

  return {
    x: box.x * width + (targetWidth - width) / 2,
    y: box.y * height + (targetHeight - height) / 2,
    width: box.width * width,
    height: box.height * height,
  }
}

const PHOTO_LIMIT = 1920
const EXPORT_LIMIT = 2304
const resultColor = { match: '#128360', mismatch: '#d51e41', unverified: '#9a5b00' }
type PhotoSource = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement

function photoSize(source: PhotoSource): { width: number; height: number } {
  const video = 'videoWidth' in source
  const image = 'naturalWidth' in source
  const width = video ? source.videoWidth : image ? source.naturalWidth : source.width
  const height = video ? source.videoHeight : image ? source.naturalHeight : source.height
  if (!width || !height || (video && source.readyState < source.HAVE_CURRENT_DATA) || (image && !source.complete)) {
    throw new Error('No photo frame is available yet.')
  }
  const scale = Math.min(1, PHOTO_LIMIT / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export function snapshotFrame(source: HTMLVideoElement | HTMLImageElement): HTMLCanvasElement {
  const { width, height } = photoSize(source)
  const frame = document.createElement('canvas')
  frame.width = width
  frame.height = height
  const context = frame.getContext('2d', { alpha: false })
  if (!context) throw new Error('Photo capture is unavailable in this browser.')
  context.drawImage(source, 0, 0, width, height)
  return frame
}

function wrapLabel(context: CanvasRenderingContext2D, label: string, maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of label.trim().split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word
    if (line && context.measureText(candidate).width > maxWidth) {
      lines.push(line)
      line = word
    } else {
      line = candidate
    }
  }
  lines.push(line)
  return lines
}

export async function capturePhoto(
  source: PhotoSource,
  annotations: Annotation[],
): Promise<Blob> {
  const { width: photoWidth, height: photoHeight } = photoSize(source)
  const lineWidth = Math.max(2, Math.round(Math.min(photoWidth, photoHeight) / 250))
  const margin = annotations.length ? lineWidth * 3 : 0
  const fontSize = Math.max(14, Math.round(photoWidth / 25))
  const font = `600 ${fontSize}px system-ui, sans-serif`
  const lineHeight = fontSize * 1.25
  const footerTop = photoHeight + margin * 2
  const footerPad = annotations.length ? fontSize * 0.66 : 0
  const rowGap = fontSize * 0.35
  const width = photoWidth + margin * 2
  const textX = footerPad + fontSize
  const textWidth = Math.max(1, width - textX - footerPad)
  const canvas = document.createElement('canvas')

  try {
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Photo capture is unavailable in this browser.')

    context.font = font
    const tags = annotations.map(({ box, label, result }) => ({
      x: margin + box.x * photoWidth,
      y: margin + box.y * photoHeight,
      width: box.width * photoWidth,
      height: box.height * photoHeight,
      lines: wrapLabel(context, label, textWidth),
      color: resultColor[result],
    }))
    const footerHeight = tags.reduce((sum, tag) => sum + tag.lines.length * lineHeight + rowGap, 0)
    const height = Math.ceil(footerTop + footerPad * 2 + footerHeight)
    const scale = Math.min(1, EXPORT_LIMIT / Math.max(width, height))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))

    context.scale(canvas.width / width, canvas.height / height)
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
    // Copy the current frame before any asynchronous work so the preview can keep playing.
    context.drawImage(source, margin, margin, photoWidth, photoHeight)

    if (tags.length) {
      context.save()
      for (const tag of tags) {
        // Intersect the clips so a border cannot cover another tag's pixels.
        context.beginPath()
        context.rect(0, 0, width, footerTop)
        context.rect(tag.x, tag.y, tag.width, tag.height)
        context.clip('evenodd')
      }
      context.lineWidth = lineWidth
      for (const tag of tags) {
        context.strokeStyle = tag.color
        context.strokeRect(
          tag.x - lineWidth,
          tag.y - lineWidth,
          tag.width + 2 * lineWidth,
          tag.height + 2 * lineWidth,
        )
      }
      context.restore()

      context.font = font
      context.textBaseline = 'middle'
      let y = footerTop + footerPad + lineHeight / 2
      for (const tag of tags) {
        context.fillStyle = tag.color
        context.fillRect(footerPad, y - fontSize * 0.2, fontSize * 0.4, fontSize * 0.4)
        context.fillStyle = '#151a23'
        for (const line of tag.lines) {
          context.fillText(line, textX, y, textWidth)
          y += lineHeight
        }
        y += rowGap
      }
    }

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error('The photo could not be saved.'))
      }, 'image/jpeg', 0.94)
    })
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}
