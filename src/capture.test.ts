import { deepStrictEqual } from 'node:assert/strict'
import { test } from 'node:test'
import { mapSourceBox } from './capture'

const box = { x: 0.125, y: 0.25, width: 0.5, height: 0.25 }

test('cover maps the tag through the centered horizontal crop', () => {
  deepStrictEqual(mapSourceBox(box, 1600, 800, 400, 800, 'cover'), {
    x: -400,
    y: 200,
    width: 800,
    height: 200,
  })
})

test('contain maps the tag through the centered vertical letterbox', () => {
  deepStrictEqual(mapSourceBox(box, 1600, 800, 400, 800, 'contain'), {
    x: 50,
    y: 350,
    width: 200,
    height: 50,
  })
})

test('an unavailable frame maps to an empty box', () => {
  deepStrictEqual(mapSourceBox(box, 0, 0, 400, 800, 'cover'), {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  })
})
