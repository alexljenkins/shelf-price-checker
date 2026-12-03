import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { refineShelfWords } from './scan-text'
import type { Word } from './scanner'

function word(text: string, confidence: number, x: number, y: number, width: number, height: number): Word {
  return { text, confidence, box: { x, y, width, height } }
}

test('refines only the selected crop and keeps the weaker confidence for a rejoined pack size', async () => {
  const frame = { x: 0.08, y: 0.4, width: 0.6, height: 0.4 }
  const words = [
    word('8.99', 66, 0.16, 0.43, 0.36, 0.11),
    word('3x%175m|', 24, 0.25, 0.565, 0.15, 0.022),
    word('12.34', 87, 0.1, 0.65, 0.04, 0.022),
    word('per', 92, 0.21, 0.65, 0.13, 0.025),
    word('Litre', 94, 0.36, 0.65, 0.09, 0.022),
  ]
  let passes = 0
  const refined = await refineShelfWords(words, frame, async (crop, options) => {
    passes++
    ok(crop.x >= frame.x && crop.y >= frame.y)
    ok(crop.x + crop.width <= frame.x + frame.width && crop.y + crop.height <= frame.y + frame.height)
    if (!options.characters) return [word('$13.34', 86, 0.1, 0.65, 0.11, 0.022), words[3]]
    if (options.characters.includes('×')) return [word('3175ml', 76, 0.25, 0.565, 0.15, 0.022)]
    return [word('6.99', 88, 0.16, 0.43, 0.36, 0.11)]
  })

  equal(passes, 3)
  deepStrictEqual(refined.map(({ text }) => text), ['6.99', '3x175ml', '$13.34', 'per', 'Litre'])
  equal(refined[1].confidence, 24)
})

test('skips additional OCR if unit price and size already have clear text', async () => {
  const words = [
    word('3x175ml', 92, 0.25, 0.565, 0.15, 0.022),
    word('$13.34', 87, 0.1, 0.65, 0.08, 0.022),
    word('per', 92, 0.21, 0.65, 0.13, 0.025),
    word('Litre', 94, 0.36, 0.65, 0.09, 0.022),
  ]
  const refined = await refineShelfWords(words, { x: 0, y: 0, width: 1, height: 1 }, async () => {
    throw new Error('The original words are enough')
  })
  equal(refined, words)
})
