import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import ts from 'typescript'

test('annotated JPEG keeps the tag readable and snapshots a playing video', async ({ page }) => {
  const source = await readFile(new URL('../src/capture.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  })

  const photo = await page.evaluate(async (moduleText) => {
    const moduleUrl = URL.createObjectURL(new Blob([moduleText], { type: 'text/javascript' }))
    const { capturePhoto, snapshotFrame } = await import(moduleUrl)
    URL.revokeObjectURL(moduleUrl)

    const feed = document.createElement('canvas')
    feed.width = 640
    feed.height = 360
    const feedContext = feed.getContext('2d')!
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    document.body.append(video)
    const stream = feed.captureStream(30)
    let background = '#505050'
    const paint = () => {
      feedContext.fillStyle = background
      feedContext.fillRect(0, 0, 640, 360)
      feedContext.fillStyle = '#f8f8f8'
      feedContext.fillRect(160, 90, 448, 180)
      feedContext.fillStyle = '#151515'
      feedContext.font = '40px sans-serif'
      feedContext.fillText('$3.20', 190, 180)
      feedContext.fillText('$7.90', 490, 180)
    }
    const frames = window.setInterval(paint, 40)
    video.srcObject = stream

    try {
      await video.play()
      const frozen = snapshotFrame(video)
      const shot = capturePhoto(video, [
        {
          box: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
          label: 'Harbour Coffee Limited Release Single Origin Ground Coffee · Calculated $4.00 / 100 g',
          result: 'mismatch',
        },
        {
          box: { x: 0.75, y: 0.25, width: 0.2, height: 0.5 },
          label: 'Corner Coffee · $7.90 / 100 g',
          result: 'match',
        },
      ])
      background = '#0000ff'

      const sample = document.createElement('canvas')
      sample.width = 1
      sample.height = 1
      const sampleContext = sample.getContext('2d')!
      await new Promise<void>((resolve) => {
        const waitForBlue = () => {
          sampleContext.drawImage(video, 30, 30, 1, 1, 0, 0, 1, 1)
          if (sampleContext.getImageData(0, 0, 1, 1).data[2] > 180) resolve()
          else video.requestVideoFrameCallback(waitForBlue)
        }
        video.requestVideoFrameCallback(waitForBlue)
      })

      const frozenBitmap = await createImageBitmap(await capturePhoto(frozen, []))
      sampleContext.drawImage(frozenBitmap, 30, 30, 1, 1, 0, 0, 1, 1)
      frozenBitmap.close()
      frozen.width = 0
      frozen.height = 0

      const blob: Blob = await shot
      const bitmap = await createImageBitmap(blob)
      const output = document.createElement('canvas')
      output.width = bitmap.width
      output.height = bitmap.height
      const context = output.getContext('2d')!
      context.drawImage(bitmap, 0, 0)
      bitmap.close()

      const pixels = (x: number, y: number, width = 1, height = 1) =>
        [...context.getImageData(x, y, width, height).data]
      const hasDarkPixels = (values: number[]) => values.some((value, index) =>
        index % 4 === 0 && value < 90 && values[index + 1] < 90 && values[index + 2] < 90)

      return {
        type: blob.type,
        paused: video.paused,
        height: output.height,
        snapshotColor: pixels(30, 30).slice(0, 3),
        frozenSnapshotColor: [...sampleContext.getImageData(0, 0, 1, 1).data.slice(0, 3)],
        borderColor: pixels(163, 180).slice(0, 3),
        adjacentTagEdge: pixels(488, 205).slice(0, 3),
        printedPrice: hasDarkPixels(pixels(193, 147, 120, 50)),
        footerText: hasDarkPixels(pixels(34, 372, 250, output.height - 372)),
      }
    } finally {
      window.clearInterval(frames)
      stream.getTracks().forEach(track => track.stop())
    }
  }, outputText)

  expect(photo.type).toBe('image/jpeg')
  expect(photo.paused).toBe(false)
  expect(photo.snapshotColor.every((channel) => channel > 50 && channel < 115)).toBe(true)
  expect(photo.frozenSnapshotColor).toEqual(photo.snapshotColor)
  expect(photo.borderColor[0]).toBeGreaterThan(photo.borderColor[1] + 50)
  expect(photo.adjacentTagEdge.every((channel) => channel > 220)).toBe(true)
  expect(photo.printedPrice).toBe(true)
  expect(photo.height).toBeGreaterThan(500)
  expect(photo.footerText).toBe(true)
})
