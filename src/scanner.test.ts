import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameSharpness } from './scanner';

function image(row: number[]): Uint8ClampedArray {
  const pixels = [];
  for (let y = 0; y < 6; y += 1) {
    for (const brightness of row) pixels.push(brightness, brightness, brightness, 255);
  }
  return Uint8ClampedArray.from(pixels);
}

test('sharp label edges rank above the same edges with motion blur', () => {
  const sharp = image([220, 220, 25, 25, 25, 220, 220]);
  const blurred = image([220, 180, 100, 25, 100, 180, 220]);

  assert.ok(frameSharpness(sharp, 7) > frameSharpness(blurred, 7));
  assert.ok(frameSharpness(blurred, 7) > 0);
});

test('a change in brightness alone leaves the score unchanged', () => {
  const row = [190, 190, 25, 25, 25, 190, 190];

  assert.equal(frameSharpness(image(row), 7), frameSharpness(image(row.map(value => value + 20)), 7));
  assert.equal(frameSharpness(image(row.map(() => 120)), 7), 0);
});
