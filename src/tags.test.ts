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

test('pairs a wide 10-pack heading with a spaced shelf price and repairs lea after the slash', () => {
  const read = (basis: string, price = '$0.48/') => parseTags([
    word('Vittoria', 0.08, 0.32, 0.13),
    word('Coffee Capsules', 0.08, 0.38, 0.55, 98, 0.05),
    word('10 Pack', 0.66, 0.38, 0.27, 98, 0.05),
    word('$4.75', 0.08, 0.50, 0.16, 98, 0.05),
    word(price, 0.08, 0.62, 0.20, 98, 0.05),
    word(basis, 0.31, 0.62, 0.12, basis === 'lea' ? 61 : 98, 0.05),
  ])[0]
  const tag = read('lea')
  assert.match(tag.name, /Coffee Capsules/)
  assert.deepEqual(tag.quantity, { amount: 10, unit: 'each' })
  assert.deepEqual(tag.offers[0].printed, { cents: 48, amount: 1, unit: 'each' })
  assert.equal(checkTag(tag, tag.offers[0]).status, 'match')

  const guessed = read('x')
  assert.equal(guessed.offers[0].printed?.cents, 48)
  assert.equal(checkTag(guessed, guessed.offers[0]).status, 'unverified')
  const wrong = read('lea', '$0.13/')
  assert.equal(checkTag(wrong, wrong.offers[0]).status, 'unverified')
  assert.equal(read('lea', '$8.90/').offers[0].printed, undefined)
  const larger = read('1ea', '$8.90/')
  assert.equal(checkTag(larger, larger.offers[0]).status, 'mismatch')
})

test('leaves a coupon minimum out of the shelf results when OCR drops the spend text', () => {
  const tags = parseTags([
    ...coffee(),
    word('15 off your Click', 0.31, 0.66, 0.25),
    word('$200', 0.47, 0.70, 0.085),
  ])
  assert.deepEqual(tags.map(tag => tag.name), ['Ground Coffee'])
})

test('normalizes count, weight and volume spellings on pack and unit prices', () => {
  for (const raw of ['1 pack', '1 item', '1 items', '1 each', '1 ea', '1 piece']) {
    assert.deepEqual(parseQuantity(raw), { amount: 1, unit: 'each' })
  }
  for (const raw of ['100 mls', '100 millilitres', '100ml']) {
    assert.deepEqual(parseQuantity(raw), { amount: 100, unit: 'mL' })
  }
  for (const raw of ['100 grams', '100g']) {
    assert.deepEqual(parseQuantity(raw), { amount: 100, unit: 'g' })
  }
  const [tag] = parseTags([
    word('Coffee 4 ounces', 0.05, 0.1, 0.21),
    word('$3.20', 0.05, 0.15, 0.1),
    word('$0.80 / oz', 0.05, 0.2, 0.14),
  ])
  assert.equal(checkTag(tag, tag.offers[0]).status, 'match')
  assert.deepEqual(parseQuantity('1 fl oz'), { amount: 29.5735295625, unit: 'mL' })
})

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
    assert.equal(annotations[index]?.result, entry.mismatch ? 'mismatch' : 'match')
    assert.deepEqual(annotations[index]?.box, tag.box)
    assert.equal(tag.box.x, entry.x)
    assert.equal(tag.box.y, entry.y)
    assert.ok(tag.box.y + tag.box.height < entry.y + 0.13)
  }
})

test('checks one tag that fills the frame', () => {
  // The words Tesseract read from a close-up photo of a single tag.
  const [tag, ...others] = parseTags([
    word('Plain', 0.101, 0.129, 0.136, 96, 0.082),
    word('Flour', 0.269, 0.129, 0.149, 95, 0.082),
    word('1', 0.444, 0.131, 0.027, 96, 0.078),
    word('kg', 0.5, 0.129, 0.064, 96, 0.102),
    word('$2.80', 0.109, 0.318, 0.56, 96, 0.289),
    word('$0.28', 0.099, 0.702, 0.14, 96, 0.082),
    word('per', 0.263, 0.72, 0.079, 84, 0.069),
    word('100', 0.364, 0.704, 0.09, 84, 0.067),
    word('g', 0.477, 0.72, 0.026, 89, 0.069),
  ])
  assert.equal(others.length, 0)
  assert.equal(tag.name, 'Plain Flour')
  assert.deepEqual(tag.quantity, { amount: 1000, unit: 'g' })
  assert.deepEqual(checkTag(tag, tag.offers[0]), {
    status: 'match', calculatedCents: 28, basis: { amount: 100, unit: 'g' },
  })
  for (const [actual, expected] of [
    [tag.box.x, 0.099], [tag.box.y, 0.129], [tag.box.x + tag.box.width, 0.669], [tag.box.y + tag.box.height, 0.789],
  ]) assert.ok(Math.abs(actual - expected) < 1e-9)
})

test('reads a close-up price above a multiline product name and Litre below it', () => {
  const photoWord = (text: string, x: number, y: number, width: number, height: number, confidence = 95) => (
    word(text, x / 1080, y / 1920, width / 1080, confidence, height / 1920)
  )
  const tagWords = [
    photoWord('4x250 mL', 45, 525, 355, 65),
    photoWord('5.69', 208, 907, 652, 270),
    photoWord('THE', 91, 1181, 102, 44),
    photoWord('GOOD', 212, 1182, 152, 46),
    photoWord('CULTURE', 384, 1185, 242, 47),
    photoWord('SOCIETY', 642, 1188, 228, 52),
    photoWord('Mango', 95, 1249, 239, 72),
    photoWord('Passionfruit', 357, 1249, 424, 64),
    photoWord('Kombucha', 98, 1345, 212, 38, 69),
    photoWord('4x250ml', 327, 1351, 178, 35),
    photoWord('$5.69', 100, 1452, 125, 40),
    photoWord('per', 242, 1464, 69, 41),
    photoWord('Litre', 334, 1460, 96, 36),
  ]
  const tags = parseTags(tagWords)
  assert.equal(tags.length, 1)
  const [tag] = tags
  assert.equal(tag.name, 'THE GOOD CULTURE SOCIETY Mango Passionfruit Kombucha')
  assert.deepEqual(tag.quantity, { amount: 1000, unit: 'mL' })
  assert.equal(tag.offers[0].priceCents, 569)
  assert.deepEqual(tag.offers[0].printed, { cents: 569, amount: 1000, unit: 'mL' })
  assert.equal(checkTag(tag, tag.offers[0]).status, 'unverified')
  assert.equal(checkTag(tag, tag.offers[0]).calculatedCents, 569)
  assert.ok(tag.box.y > 0.45)

  const [withDollar] = parseTags([...tagWords, photoWord('$', 94, 900, 82, 144)])
  assert.deepEqual(checkTag(withDollar, withDollar.offers[0]), {
    status: 'match', calculatedCents: 569, basis: { amount: 1000, unit: 'mL' },
  })

  const [uncertain] = parseTags(tagWords.map((entry) => entry.text !== '$5.69' ? entry : { ...entry, text: '55.69' }))
  assert.equal(checkTag(uncertain, uncertain.offers[0]).status, 'unverified')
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

test('a tag with no printed unit price still gets a photo outline', () => {
  const tags = parseTags(coffee().slice(0, 4))
  assert.deepEqual(annotationsFor(tags), [{ box: tags[0].box, result: 'unverified', label: 'Ground Coffee · Check $10.00' }])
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

test('shows a plain decimal price for confirmation without flagging or saving it', () => {
  const [tag] = parseTags([
    word('Plain Flour', 0.1, 0.08, 0.19),
    word('1 kg', 0.3, 0.08, 0.058),
    word('2.80', 0.1, 0.142, 0.16, 95, 0.06),
    word('28c per 100g', 0.1, 0.222, 0.15),
  ])
  assert.equal(tag.name, 'Plain Flour')
  assert.equal(tag.offers[0].priceCents, 280)
  assert.equal(tag.offers[0].uncertain, true)
  assert.equal(checkTag(tag, tag.offers[0]).status, 'unverified')
  assert.equal(annotationsFor([tag])[0].result, 'unverified')
})

test('shows large dollars with smaller raised cents without a currency symbol', () => {
  const [tag] = parseTags([
    word('Plain Flour', 0.101, 0.129, 0.32, 96, 0.082),
    word('1 kg', 0.44, 0.129, 0.12, 96, 0.082),
    word('2', 0.109, 0.322, 0.069, 75, 0.238),
    word('80', 0.24, 0.336, 0.11, 75, 0.116),
    word('28c per 100g', 0.099, 0.704, 0.35, 91, 0.082),
  ])
  assert.equal(tag.offers[0].priceCents, 280)
  assert.equal(checkTag(tag, tag.offers[0]).status, 'unverified')
  assert.equal(parseTags([word('Serving size 2.80 g', 0.1, 0.1, 0.2)]).length, 0)
})
