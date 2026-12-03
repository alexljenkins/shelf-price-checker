import assert from 'node:assert/strict'
import { test } from 'node:test'
import { annotationsFor } from './overlay'
import type { Word } from './scanner'
import { checkPrice, checkTag, compareUnitPrices, findPackQuantity, parseMoney, parseQuantity, parseTags, preferredOffer } from './tags'
import type { Offer } from './tags'

function word(text: string, x: number, y: number, width: number, confidence = 98, height = 0.028): Word {
  return { text, confidence, box: { x, y, width, height } }
}

function coffee(cents = '$3.20/100g', confidence = 98): Word[] {
  return [
    word('Ground Coffee', 0.05, 0.1, 0.18),
    word('250', 0.24, 0.1, 0.035),
    word('g', 0.28, 0.1, 0.014),
    word('$10.00', 0.05, 0.15, 0.1),
    word(cents, 0.06, 0.2, 0.13, confidence),
  ]
}

test('checks each aligned shelf tag using its own numbers', () => {
  const tags = parseTags([
    ...coffee(),
    word('Dark Tea', 0.46, 0.1, 0.11),
    word('500g', 0.585, 0.1, 0.06),
    word('$8.00', 0.46, 0.15, 0.08),
    word('$1.60', 0.46, 0.2, 0.07),
    word('per', 0.535, 0.2, 0.03),
    word('100 g', 0.57, 0.2, 0.07),
  ])
  assert.deepEqual(tags.map((tag) => tag.name), ['Ground Coffee', 'Dark Tea'])
  const [first, second] = tags
  assert.equal(checkTag(first, first.offers[0]).status, 'mismatch')
  assert.equal(checkTag(first, first.offers[0]).calculatedCents, 400)
  assert.equal(checkTag(second, second.offers[0]).status, 'match')
  assert.ok(first.box.x + first.box.width < second.box.x)

  const corrected = checkPrice({ amount: 300, unit: 'g' }, second.offers[0])
  assert.equal(corrected.status, 'mismatch')
  assert.equal(corrected.calculatedCents, 267)
})

test('checks four similarly sized products in a two-row shelf grid', () => {
  const shelf = [
    { name: 'Harbour Dark', x: 0.08, y: 0.12, size: 250, price: '$10.00', printed: '$3.75', expected: 400, mismatch: true },
    { name: 'Harbour Light', x: 0.53, y: 0.12, size: 260, price: '$9.88', printed: '$3.80', expected: 380, mismatch: false },
    { name: 'Harbour Roast', x: 0.08, y: 0.25, size: 240, price: '$11.52', printed: '$4.80', expected: 480, mismatch: false },
    { name: 'Harbour Blend', x: 0.53, y: 0.269, size: 255, price: '$10.71', printed: '$4.29', expected: 420, mismatch: true },
  ]
  const tags = parseTags(shelf.flatMap(({ name, x, y, size, price, printed }) => [
    word(name, x, y, 0.16),
    word(`${size} g`, x + 0.173, y, 0.06),
    word(price, x, y + 0.039, 0.1),
    word(`${printed}/100g`, x + 0.006, y + 0.079, 0.13),
  ]))
  assert.deepEqual(tags.map((tag) => tag.name), shelf.map(({ name }) => name))
  const annotations = annotationsFor(tags)

  for (const [index, entry] of shelf.entries()) {
    const tag = tags[index]
    assert.deepEqual(tag.quantity, { amount: entry.size, unit: 'g' })
    assert.equal(tag.offers.length, 1)
    assert.deepEqual(tag.offers[0], {
      kind: 'regular', packCount: 1, priceCents: parseMoney(entry.price),
      printed: { amount: 100, unit: 'g', cents: parseMoney(entry.printed) },
    })
    assert.deepEqual(checkTag(tag, tag.offers[0]), {
      status: entry.mismatch ? 'mismatch' : 'match',
      calculatedCents: entry.expected,
      basis: { amount: 100, unit: 'g' },
    })
    assert.equal(annotations[index]?.mismatch, entry.mismatch)
    assert.deepEqual(annotations[index]?.box, tag.box)
    assert.equal(tag.box.x, entry.x)
    assert.equal(tag.box.y, entry.y)
    assert.ok(tag.box.y + tag.box.height < entry.y + 0.13)
  }
})

test('an adjacent product with no usable selling price keeps its own label numbers', () => {
  const [first] = parseTags([
    word('Ground Coffee', 0.1, 0.1, 0.18),
    word('$10.00', 0.13, 0.15, 0.1),
    word('Dark Tea', 0.31, 0.1, 0.11),
    word('500g', 0.43, 0.1, 0.06),
    word('$1.60/100g', 0.32, 0.15, 0.12),
  ])
  assert.equal(first.quantity, undefined)
  assert.equal(first.offers[0].printed, undefined)
  assert.equal(checkTag(first, first.offers[0]).status, 'unverified')
})

test('withholds a mismatch when a digit has low OCR confidence', () => {
  const [tag] = parseTags(coffee('$3.20/100g', 52))
  assert.equal(checkTag(tag, tag.offers[0]).status, 'unverified')
  assert.equal(checkTag(tag, tag.offers[0]).calculatedCents, 400)
})

test('assigns a printed unit price to its current offer and keeps reference terms', () => {
  const [tag] = parseTags([
    word('Coffee 250g', 0.07, 0.1, 0.15),
    word('Was $12.00', 0.07, 0.15, 0.11),
    word('Now $10.00', 0.07, 0.2, 0.12),
    word('$4.00/100g', 0.21, 0.2, 0.15),
  ])
  assert.equal(tag.offers.length, 2)
  assert.deepEqual(tag.offers[0], { kind: 'was', terms: 'Was', priceCents: 1200, packCount: 1 })
  const preferred = preferredOffer(tag)!
  assert.equal(preferred.kind, 'special')
  assert.equal(preferred.terms, 'Now')
  assert.equal(checkTag(tag, preferred).status, 'match')
})

test('withholds a flag when a shared unit price could describe either offer', () => {
  const [tag] = parseTags([
    word('Coffee 250g', 0.07, 0.1, 0.17),
    word('Was $12.00', 0.07, 0.15, 0.12),
    word('$4.80/100g', 0.07, 0.2, 0.12),
    word('Now $10.00', 0.07, 0.25, 0.12),
  ])
  assert.ok(tag.offers.every((offer) => checkTag(tag, offer).status === 'unverified'))
})

test('keeps member and multibuy conditions attached to their prices', () => {
  const [tag] = parseTags([
    word('Coffee 250g', 0.07, 0.1, 0.17),
    word('$12.00', 0.07, 0.15, 0.12),
    word('Member price $10.00', 0.07, 0.19, 0.15),
    word('2 for $18.00', 0.07, 0.23, 0.12),
    word('$3.60/100g', 0.21, 0.23, 0.12),
  ])
  assert.equal(preferredOffer(tag)?.kind, 'regular')
  const member = tag.offers.find((offer) => offer.kind === 'member')!
  const multibuy = tag.offers.find((offer) => offer.kind === 'multibuy')!
  assert.equal(member.terms, 'Member price')
  assert.equal(multibuy.terms, '2 for')
  assert.equal(multibuy.packCount, 2)
  assert.equal(checkTag(tag, multibuy).status, 'match')
})

test('keeps card terms on a special price and leaves unsupported conditions unverified', () => {
  const [memberTag] = parseTags([
    word('Coffee 250g', 0.07, 0.1, 0.19),
    word('Special $10.00 with card', 0.07, 0.15, 0.22),
    word('$4.00/100 g', 0.07, 0.2, 0.12),
  ])
  const member = preferredOffer(memberTag)!
  assert.equal(member.kind, 'member')
  assert.equal(member.terms, 'Special · with card')
  assert.equal(checkTag(memberTag, member).status, 'match')

  const [conditionalTag] = parseTags([
    ...coffee(),
    word('When you buy 2', 0.06, 0.175, 0.12, 98, 0.015),
  ])
  const conditional = preferredOffer(conditionalTag)!
  assert.equal(conditional.terms, 'When you buy 2')
  assert.equal(checkTag(conditionalTag, conditional).status, 'unverified')
})

test('combines superscript cents using the printed digits and their geometry', () => {
  const [tag] = parseTags([
    word('Coffee 250g', 0.07, 0.1, 0.19),
    word('$4', 0.07, 0.15, 0.08, 98, 0.05),
    word('99', 0.155, 0.15, 0.035, 98, 0.022),
    word('$2.00/100 g', 0.07, 0.22, 0.13),
  ])
  assert.equal(tag.offers[0].priceCents, 499)
  assert.equal(checkTag(tag, tag.offers[0]).status, 'match')
})

test('uses exact half-up rounding, compatible bases and unrounded comparison', () => {
  const quantity = parseQuantity('1.6 L')!
  const offer: Offer = {
    kind: 'regular', priceCents: 100, packCount: 1, printed: { cents: 63, amount: 1000, unit: 'mL' },
  }
  assert.deepEqual(checkPrice(quantity, offer), {
    status: 'match', calculatedCents: 63, basis: { amount: 1000, unit: 'mL' },
  })
  assert.equal(parseMoney('$ 4 . 99'), 499)
  assert.deepEqual(parseQuantity('6 x 0.33 L'), { amount: 1980, unit: 'mL' })
  assert.deepEqual(parseQuantity('each'), { amount: 1, unit: 'each' })
  assert.equal(checkPrice({ amount: 1600, unit: 'g' }, offer).status, 'unverified')
  assert.equal(compareUnitPrices(quantity, offer, { amount: 1599, unit: 'mL' }, offer), -1)
  assert.equal(compareUnitPrices(quantity, offer, { amount: 1600, unit: 'g' }, offer), undefined)
})

test('reads only a plausible net quantity from the pack scan', () => {
  const label = [
    word('Net weight 750 g', 0.1, 0.1, 0.25),
    word('Serving size 30 g', 0.1, 0.2, 0.25),
    word('Per 100 g', 0.1, 0.3, 0.14),
    word('$3.20/100g', 0.1, 0.4, 0.14),
    word('Fat 12 g', 0.1, 0.45, 0.14),
  ]
  assert.deepEqual(findPackQuantity(label), { amount: 750, unit: 'g' })
  assert.equal(findPackQuantity(label.slice(1)), undefined)
  assert.equal(findPackQuantity([...label, word('Net weight 800 g', 0.1, 0.5, 0.25)]), undefined)
})
