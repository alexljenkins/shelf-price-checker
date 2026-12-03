import assert from 'node:assert/strict';
import test from 'node:test';
import { createTrip } from './compare';
import type { Tag } from './tags';

test('manual pack and price edits survive a reload and a repeat scan', () => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    },
  });

  const seen: Tag = {
    name: 'Harbour Coffee',
    quantity: { amount: 250, unit: 'g' },
    offers: [{ kind: 'regular', priceCents: 1000, packCount: 1 }],
    box: { x: 0.1, y: 0.1, width: 0.3, height: 0.2 },
    confidence: 0.9,
  };
  const trip = createTrip(() => {});
  trip.record(seen);
  const corrected = { ...seen, name: 'Harbour Classic Coffee', quantity: { amount: 500, unit: 'g' as const } };
  corrected.offers = [{ ...seen.offers[0], priceCents: 1200 }];
  trip.record(corrected, seen);

  const restored = createTrip(() => {});
  restored.record(seen);
  const result = restored.confirmed(seen);
  assert.equal(restored.count, 1);
  assert.equal(result.name, corrected.name);
  assert.deepEqual(result.quantity, corrected.quantity);
  assert.equal(result.offers[0].priceCents, 1200);

  restored.clear();
  assert.equal(createTrip(() => {}).count, 0);
});
