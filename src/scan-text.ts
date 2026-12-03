import type { Box, Word } from './scanner'

export type DetailOptions = {
  segmentation: 'line'
  enhance: true
  characters: string
}

const moneyCharacters = '$0123456789.,'
const quantityCharacters = '0123456789xX×mMlLgGkKcC.,'
const amount = /^\$?\d+[.,]\d{2}$/
const currencyAmount = /^\$\d+[.,]\d{2}$/
const unit = /^(?:lit(?:re|er)s?|millilit(?:re|er)s?|kilograms?|grams?|kg|mg|ml|cl|g|l|each|ea)$/i
const packAmount = /^(\d+)[x×](\d+(?:[.,]\d+)?)(?:kg|mg|ml|cl|g|l)$/i
const singleAmount = /^(\d+(?:[.,]\d+)?)(?:kg|mg|ml|cl|g|l)$/i
const brokenPack = /^\d+[x×%]+\d+(?:[.,]\d+)?[^\d\s].*$/i
const right = (box: Box) => box.x + box.width
const bottom = (box: Box) => box.y + box.height
const middle = (box: Box) => box.y + box.height / 2
const sameLine = (a: Box, b: Box) => Math.abs(middle(a) - middle(b)) <= Math.max(a.height, b.height) * 0.45
const horizontallyOverlaps = (a: Box, b: Box) => a.x < right(b) && b.x < right(a)

function combine(words: Word[]): Word | undefined {
  if (!words.length) return
  const ordered = [...words].sort((a, b) => a.box.x - b.box.x)
  const x = ordered[0].box.x
  const y = Math.min(...words.map(({ box }) => box.y))
  return {
    text: ordered.map(({ text }) => text.trim()).join(''),
    confidence: Math.min(...words.map(({ confidence }) => confidence)),
    box: {
      x, y,
      width: Math.max(...words.map(({ box }) => right(box))) - x,
      height: Math.max(...words.map(({ box }) => bottom(box))) - y,
    },
  }
}

export async function refineShelfWords(
  words: Word[],
  frame: Box,
  recognize: (crop: Box, options: DetailOptions) => Promise<Word[]>,
): Promise<Word[]> {
  const replacements = new Map<Word, Word>()
  const additions: Word[] = []
  const confidenceScale = words.some(({ confidence }) => confidence > 1) ? 100 : 1
  const unitAnchors = words.filter(({ text }) => /^(?:per|\/)$/i.test(text))
  let passes = 0

  async function read(x: number, y: number, toX: number, toY: number, characters: string) {
    const left = Math.max(frame.x, x)
    const top = Math.max(frame.y, y)
    const width = Math.min(right(frame), toX) - left
    const height = Math.min(bottom(frame), toY) - top
    if (passes >= 3 || width <= 0 || height <= 0 || width * height > frame.width * frame.height / 4) return []
    passes++
    return recognize({ x: left, y: top, width, height }, { segmentation: 'line', enhance: true, characters })
  }

  for (const anchor of unitAnchors) {
    if (passes >= 3) break
    const { box } = anchor
    const row = words.filter(word => word !== anchor && sameLine(word.box, box))
    const basis = row.find(word => unit.test(word.text) && word.box.x >= right(box)
      && word.box.x - right(box) < box.width * 3)
    if (!basis) continue
    const before = row.filter(word => word.box.x < box.x && box.x - right(word.box) < box.width * 2)
      .sort((a, b) => right(b.box) - right(a.box))
    const previous = before[0]
    const symbol = before[1]?.text === '$'
    const original = previous && /^[$S£€]?\d/.test(previous.text) ? previous : undefined
    const basisGlyph = basis.box.width / basis.text.length
    const characterWidth = original ? original.box.width / original.text.length : box.width / anchor.text.length
    const amountBox = original?.box ?? box
    const extension = original ? (amount.test(original.text) ? 0.25 : 3.2) : 6.2
    const lineLeft = amountBox.x - extension * characterWidth
    if (!original || (!currencyAmount.test(original.text) && !(symbol && amount.test(original.text)))) {
      // If the first amount box is clipped, "per" can already cover part of the amount.
      const clipped = original && amount.test(original.text) && characterWidth < basisGlyph * 0.65
      let printed: Word | undefined
      if (clipped) {
        const lineHeight = Math.min(box.height, basis.box.height)
        const rowWords = await read(amountBox.x - basisGlyph * 0.6, Math.min(amountBox.y, basis.box.y) - lineHeight * 0.2,
          right(basis.box) + basisGlyph * 0.7, Math.max(bottom(box), bottom(basis.box)) + lineHeight * 0.23, '')
        const separator = rowWords.find(({ text }) => /^(?:per|\/)$/i.test(text))
        printed = separator && rowWords.find(word => word.box.x < separator.box.x && currencyAmount.test(word.text))
      } else {
        printed = combine(await read(lineLeft, amountBox.y - amountBox.height * 0.2,
          box.x - characterWidth * 0.2, bottom(amountBox) + amountBox.height * 0.25, moneyCharacters))
      }
      if (printed && currencyAmount.test(printed.text)) {
        if (original) replacements.set(original, printed)
        else additions.push(printed)
      }
    }

    const detail = words.filter(word => !replacements.has(word) && brokenPack.test(word.text) && !packAmount.test(word.text)
      && middle(word.box) < box.y && box.y - bottom(word.box) < box.height * 7
      && word.box.x >= amountBox.x - box.width && word.box.x < right(basis.box) + box.width)
      .sort((a, b) => bottom(b.box) - bottom(a.box))[0]
    if (detail) {
      const detailBox = detail.box
      const glyph = detailBox.width / detail.text.length
      const refined = combine(await read(detailBox.x - glyph * 0.65, detailBox.y - detailBox.height * 0.3,
        right(detailBox) + glyph, bottom(detailBox) + detailBox.height * 0.35, quantityCharacters))
      const originalDigits = detail.text.match(/^(\d+)[x×%]+(\d+(?:[.,]\d+)?)/i)
      if (refined && originalDigits) {
        const [, count, size] = originalDigits
        const pack = refined.text.match(packAmount)
        if (pack?.[1] === count && pack[2] === size) {
          replacements.set(detail, refined)
        } else if (/[x×]/i.test(originalDigits[0]) && refined.text.match(singleAmount)?.[1] === count + size) {
          const text = `${count}x${refined.text.slice(count.length)}`
          replacements.set(detail, { ...refined, text, confidence: Math.min(detail.confidence, refined.confidence) })
        }
      }
    }

    const unitLine = { ...box, x: lineLeft, width: right(basis.box) - lineLeft }
    const headline = words.filter(word => !replacements.has(word) && amount.test(word.text) && !word.text.startsWith('$')
      && word.confidence < confidenceScale * 0.75 && word.box.height > box.height * 3
      && box.y - word.box.y < box.height * 18 && bottom(word.box) < box.y
      && horizontallyOverlaps(word.box, unitLine)).sort((a, b) => b.box.height - a.box.height)[0]
    if (headline) {
      const priceBox = headline.box
      const glyph = priceBox.width / headline.text.length
      // Keep the product heading below the large digits out of the single-line crop.
      const nextLine = Math.min(...words.filter(word => word !== headline && horizontallyOverlaps(word.box, priceBox)
        && word.box.y >= bottom(priceBox) - priceBox.height * 0.03).map(word => word.box.y))
      const refined = combine(await read(priceBox.x - glyph * 0.09, priceBox.y - priceBox.height * 0.03,
        right(priceBox) + glyph * 0.1, Math.min(nextLine, bottom(priceBox) + priceBox.height * 0.04), moneyCharacters))
      if (refined && amount.test(refined.text) && refined.confidence > headline.confidence) {
        replacements.set(headline, refined)
      }
    }
  }

  return replacements.size || additions.length ? [...words.map(word => replacements.get(word) ?? word), ...additions] : words
}

// Stretch the central 99% of luminance and join broken fine-print strokes by one pixel.
export function strengthenFinePrint({ data, width, height }: ImageData): void {
  const light = new Uint8Array(width * height)
  const histogram = new Uint32Array(256)
  for (let i = 0; i < light.length; i++) {
    const offset = i * 4
    light[i] = (data[offset] * 77 + data[offset + 1] * 150 + data[offset + 2] * 29) >> 8
    histogram[light[i]]++
  }

  let low = 0
  let high = 255
  let trimLow = Math.floor(light.length / 200)
  let trimHigh = trimLow
  while (low < high && trimLow >= histogram[low]) trimLow -= histogram[low++]
  while (high > low && trimHigh >= histogram[high]) trimHigh -= histogram[high--]
  if (high === low) return
  const stretch = 255 / (high - low)
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - 1) * width
    const center = y * width
    const beneath = Math.min(height - 1, y + 1) * width
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - 1)
      const right = Math.min(width - 1, x + 1)
      const shade = Math.min(light[top + left], light[top + x], light[top + right],
        light[center + left], light[center + x], light[center + right],
        light[beneath + left], light[beneath + x], light[beneath + right])
      const offset = (center + x) * 4
      data[offset] = data[offset + 1] = data[offset + 2] = (shade - low) * stretch
    }
  }
}
