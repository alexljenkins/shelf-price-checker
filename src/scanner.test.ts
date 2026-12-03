import assert from 'node:assert/strict'
import { test } from 'node:test'
import { viewMoved } from './scanner'

const width = 40
const height = 28
const step = 4

// A shelf of packs, 4 samples per signature cell so the view can slide by part of a cell.
function shelf(seed: number): (x: number, y: number) => number {
  const packs = new Map<string, number>()
  return (x, y) => {
    const key = `${Math.floor(x / 14)},${Math.floor(y / 22)}`
    if (!packs.has(key)) {
      const hash = Math.sin(seed + packs.size * 12.9898 + key.length * 78.233) * 43758.5453
      packs.set(key, 30 + Math.floor((hash - Math.floor(hash)) * 200))
    }
    return packs.get(key)!
  }
}

function frame(scene: (x: number, y: number) => number, slideX = 0, slideY = 0, light = 0) {
  const pixels = new Uint8Array(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0
      for (let i = 0; i < step * step; i += 1) {
        sum += scene(x * step + i % step + slideX + 400, y * step + Math.floor(i / step) + slideY + 400)
      }
      pixels[y * width + x] = Math.min(255, sum / (step * step) + light)
    }
  }
  return { width: 1080, height: 1920, crop: { x: 0, y: 174, width: 1080, height: 1572 }, pixels }
}

test('keeps a read when a hand-held view slides a little during it', () => {
  const scene = shelf(1)
  const start = frame(scene)
  for (const [x, y] of [[1, 0], [2, 2], [-3, 1], [6, -3], [-7, 5]]) {
    assert.equal(viewMoved(start, frame(scene, x, y)), false, `slide ${x},${y}`)
  }
})

test('drops a read when the view moves to another part of the shelf', () => {
  const scene = shelf(1)
  const start = frame(scene)
  for (const [x, y] of [[24, 0], [0, 24], [-60, 30]]) {
    assert.equal(viewMoved(start, frame(scene, x, y)), true, `slide ${x},${y}`)
  }
  assert.equal(viewMoved(start, frame(shelf(2))), true)
  assert.equal(viewMoved(start, { ...start, width: 1920, height: 1080 }), true)
})

test('follows the light on a plain surface', () => {
  const wall = () => 120
  assert.equal(viewMoved(frame(wall), frame(wall, 0, 0, 3)), false)
  assert.equal(viewMoved(frame(wall), frame(wall, 0, 0, 12)), true)
})
