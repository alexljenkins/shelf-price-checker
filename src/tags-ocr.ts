import type { Box, Word } from './scanner'
import { checkPrice } from './tags'
import type { Offer, PrintedPrice, Quantity, Tag } from './tags'
import { parseMoney, parseQuantity, quantityUnits } from './tags-values'

type Field<T> = { value: T; box: Box; confidence: number; line: Line }
type Range = { start: number; end: number }
type Line = { text: string; words: (Word & Range)[] }
type Kind = Offer['kind'] | 'ignore' | 'unsupported'
type Terms = { kind: Kind; text: string; count: number }
type Heading = Field<string> & { lines: Line[]; last: Box }
type Price = Field<Offer> & { heading?: Heading; printedBox?: Box }
type Printed = Field<PrintedPrice> & { kind?: Kind; inferred?: 'one-each' | 'unknown' }

const currency = '(?:\\$\\s*\\d+(?:\\s*\\.\\s*\\d{1,2})?(?![\\d.]|\\s*\\.\\s*\\d)|\\b\\d+\\s*[¢c](?!\\w))'
const plainPrice = /^\d{1,4}\s*\.\s*\d{2}$/
const amount = `(?:(?:\\d+)\\s*[x×]\\s*)?\\d+(?:[.,]\\d+)?\\s*${quantityUnits}`
const basis = `(?:\\d+(?:[.,]\\d+)?\\s*)?${quantityUnits}\\b`
const printedBasis = new RegExp(`^\\s*(?:(?:/|\\bper\\b)\\s*(${basis})|(each|ea)\\b)`, 'i')
const unitSeparator = /^\s*(?:\/|\bper\b)/i
const shortSlashBasis = /^\s*\/\s*([li]\s*ea|\p{L}{0,4})\s*$/iu
const marker = [
  '(?<multibuy>\\d+\\s+for)',
  '(?<member>members?(?:\\s+(?:only|price))?|clubcard(?:\\s+price)?|with\\s+(?:a\\s+)?(?:card|membership)|loyalty(?:\\s+price)?)',
  '(?<special>special(?:\\s+price)?|now|sale(?:\\s+price)?|reduced(?:\\s+to)?)',
  '(?<regular>regular(?:\\s+price)?|usual(?:\\s+price)?)',
  '(?<was>was|previously|previous\\s+price)',
  '(?<ignore>save|saving|savings|discount)',
].join('|')
const termsPattern = () => new RegExp(`\\b(?:${marker})\\b`, 'gi')
const conditional = /\b(?:when you buy|buy \d+|minimum (?:spend|purchase)|with coupon|online only|off your)\b/i
const nutrition = /\b(?:servings?|nutrition(?:al)?|average quantity|per serve)\b/i
const nutrient = /^(?:energy|protein|fat|carbohydrates?|sugars?|dietary (?:fibre|fiber)|sodium)\s*:?\s*\d/i
const net = /\bnet(?:t)?(?:\s+(?:weight|contents?|volume|wt\.?))?\s*[:.]?\s*$/i
const noise = /^(?:net(?:t)?|weight|volume|contents?|only|for|price|unit price|ea|each|per|valid|offer ends|expires|limited time|shelf price|product|item|sku)$/i
const termPriority: Kind[] = ['ignore', 'was', 'multibuy', 'member', 'special', 'regular']

function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x))
  const y = Math.min(...boxes.map((box) => box.y))
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  }
}

function center(box: Box): number {
  return box.y + box.height / 2
}

function gap(start: number, size: number, otherStart: number, otherSize: number): number {
  return Math.max(start - otherStart - otherSize, otherStart - start - size, 0)
}

function horizontalGap(a: Box, b: Box): number {
  return gap(a.x, a.width, b.x, b.width)
}

function distance(a: Box, b: Box): number {
  const vertical = gap(a.y, a.height, b.y, b.height)
  const horizontal = horizontalGap(a, b)
  const horizontalCenter = Math.abs(a.x + a.width / 2 - b.x - b.width / 2)
  return Math.hypot(horizontal * 1.5, vertical) + horizontalCenter * 0.32 + Math.abs(center(a) - center(b)) * 0.2
}

function nearest<T>(candidates: T[], measure: (candidate: T) => number, limit = 0.17): T | undefined {
  let best: T | undefined
  let score = limit
  let next = Infinity
  for (const candidate of candidates) {
    const value = measure(candidate)
    if (value < score) {
      next = best === undefined ? Infinity : score
      score = value
      best = candidate
    } else {
      next = Math.min(next, value)
    }
  }
  if (next - score >= Math.max(0.012, score * 0.25)) return best
}

function makeLine(words: Word[]): Line {
  const line: Line = { text: '', words: [] }
  for (const [index, word] of words.entries()) {
    const previous = words[index - 1]
    // Shelf labels sometimes print the two cents digits as superscript.
    const bare = previous && words.length === 2 && /^\d{1,4}$/.test(previous.text)
    const splitCents = previous && /^\d{2}$/.test(word.text)
      && (bare || /^\$\d+$/.test(previous.text) || (/^\d+$/.test(previous.text) && words[index - 2]?.text === '$'))
      && word.box.height <= previous.box.height * 0.75 && word.box.y < center(previous.box)
      && horizontalGap(word.box, previous.box) < (bare ? 0.028 : 0.014)
    const spacing = index === 0 ? '' : splitCents ? '.' : ' '
    line.text += spacing
    const start = line.text.length
    line.text += word.text
    line.words.push({ ...word, start, end: line.text.length })
  }
  return line
}

function readLines(words: Word[]): Line[] {
  const scale = words.some((word) => word.confidence > 1) ? 100 : 1
  const usable = words
    .map((word) => ({ ...word, text: word.text.trim(), confidence: word.confidence / scale }))
    .filter((word) => word.text && word.box.width > 0 && word.box.height > 0 && Number.isFinite(word.confidence))
    .sort((a, b) => center(a.box) - center(b.box))
  const rows: { words: Word[]; box: Box }[] = []
  for (const word of usable) {
    const row = rows.find((entry) => {
      const verticalGap = Math.abs(center(entry.box) - center(word.box))
      return verticalGap <= Math.max(entry.box.height, word.box.height) * 0.47
        && gap(entry.box.y, entry.box.height, word.box.y, word.box.height) === 0
    })
    if (!row) rows.push({ words: [word], box: word.box })
    else {
      row.words.push(word)
      if (word.box.height > row.box.height) row.box = word.box
    }
  }

  return rows.flatMap((row) => {
    const chunks: Word[][] = []
    for (const word of row.words.sort((a, b) => a.box.x - b.box.x)) {
      const chunk = chunks.at(-1)
      const previous = chunk?.at(-1)
      const spacing = Math.min(0.042, Math.max(0.024, row.box.height * 0.95))
      if (!chunk || !previous || horizontalGap(previous.box, word.box) > spacing) chunks.push([word])
      else chunk.push(word)
    }
    return chunks.map(makeLine)
  })
}

function field<T>(line: Line, start: number, end: number, value: T): Field<T> {
  const words = line.words.filter((word) => word.start < end && word.end > start)
  return {
    value,
    line,
    box: union(words.map((word) => word.box)),
    confidence: Math.min(...words.map((word) => word.confidence)),
  }
}

function quantities(line: Line, occupied: Range[] = []): (Field<Quantity> & Range)[] {
  return Array.from(line.text.matchAll(new RegExp(`(?<![\\d.,\\p{L}])${amount}\\b`, 'giu'))).flatMap((match) => {
    const start = match.index
    const end = start + match[0].length
    if (occupied.some((range) => range.start < end && range.end > start)) return []
    const before = line.text.slice(0, start)
    if (/(?:\/|\bper)\s*$/i.test(before)) return []
    const value = parseQuantity(match[0])
    return value ? [{ ...field(line, start, end, value), start, end }] : []
  })
}

function termsOf(match: RegExpMatchArray): Terms {
  const kind = Object.keys(match.groups ?? {}).find((name) => match.groups?.[name]) as Kind
  return { kind, text: match[0], count: kind === 'multibuy' ? Number.parseInt(match[0], 10) : 1 }
}

function lineFields(line: Line) {
  const prices: Price[] = []
  const printed: Printed[] = []
  const detachedTerms: Field<Terms>[] = []
  const occupied: Range[] = []
  const money = Array.from(line.text.matchAll(new RegExp(`${currency}|${plainPrice.source}|^\\d{1,4}\\.\\d{2}(?=\\s*/)`, 'gi')))
  const terms = Array.from(line.text.matchAll(termsPattern()))
  const unsupported = line.text.match(conditional)
  const usedTerms = new Set<RegExpMatchArray>()

  for (const [index, match] of money.entries()) {
    const start = match.index
    const moneyEnd = start + match[0].length
    const afterMoney = line.text.slice(moneyEnd)
    const basisMatch = afterMoney.match(printedBasis)
    const damagedBasis = !basisMatch ? afterMoney.match(shortSlashBasis) : null
    const end = moneyEnd + (basisMatch?.[0].length ?? damagedBasis?.[0].length ?? 0)
    const prefix = terms.find((entry) => entry.index < start && !usedTerms.has(entry)
      && /^\s*[:=-]?\s*$/.test(line.text.slice(entry.index + entry[0].length, start)))
    const suffix = terms.find((entry) => {
      if (entry.index < end || usedTerms.has(entry) || !/^\s*[:=-]?\s*$/.test(line.text.slice(end, entry.index))) return false
      const nextPrice = money[index + 1]
      return !nextPrice || !/^\s*[:=-]?\s*$/.test(line.text.slice(entry.index + entry[0].length, nextPrice.index))
    })
    const nearbyTerms = [prefix, suffix].flatMap((entry) => {
      if (!entry) return []
      usedTerms.add(entry)
      return [termsOf(entry)]
    })
    const term = termPriority.map((kind) => nearbyTerms.find((entry) => entry.kind === kind)).find(Boolean)
    const rangeStart = prefix?.index ?? start
    const rangeEnd = suffix ? suffix.index + suffix[0].length : end
    occupied.push({ start: rangeStart, end: rangeEnd })
    const cents = parseMoney(match[0])
    if (cents === undefined || term?.kind === 'ignore' || term?.kind === 'unsupported'
      || /\b(?:you |minimum )spend\s*$/i.test(line.text.slice(0, start)) || /^\s*\+/.test(afterMoney)) continue

    if (basisMatch) {
      const printedQuantity = basisMatch[1] ?? basisMatch[2]
      const quantity = parseQuantity(/^\d/.test(printedQuantity) ? printedQuantity : `1 ${printedQuantity}`)
      if (quantity) printed.push({ ...field(line, rangeStart, rangeEnd, { cents, ...quantity }), kind: term?.kind })
      continue
    }
    if (damagedBasis) {
      const evidence = field(line, rangeStart, rangeEnd, { cents, amount: 1, unit: 'each' as const })
      const inferred = /^[li]\s*ea$/i.test(damagedBasis[1]) && evidence.confidence >= 0.5 ? 'one-each' : 'unknown'
      const confidence = inferred === 'one-each' ? field(line, start, moneyEnd, cents).confidence : evidence.confidence
      printed.push({ ...evidence, confidence, kind: term?.kind, inferred })
      continue
    }
    if (unitSeparator.test(afterMoney)) continue
    const offer: Offer = {
      kind: term?.kind ?? 'regular',
      priceCents: cents,
      packCount: term?.count ?? 1,
    }
    if (term) offer.terms = nearbyTerms.map((entry) => entry.text).join(' · ')
    if (unsupported) {
      offer.uncertain = true
      offer.terms = line.text
    }
    const price = field(line, rangeStart, rangeEnd, offer)
    if (plainPrice.test(match[0])) {
      if (price.confidence < 0.65) continue
      // An isolated decimal can be a price or another number on the shelf.
      offer.uncertain = true
    }
    prices.push(price)
  }

  for (const entry of terms) {
    if (usedTerms.has(entry)) continue
    const term = termsOf(entry)
    // A standalone sign can label a price on the line below.
    const remainder = line.text.slice(0, entry.index) + line.text.slice(entry.index + entry[0].length)
    if (/^[\s:!=-]*$/.test(remainder) && term.kind !== 'ignore') {
      detachedTerms.push(field(line, entry.index, entry.index + entry[0].length, term))
    } else if (term.kind !== 'ignore') {
      continue
    }
    occupied.push({ start: entry.index, end: entry.index + entry[0].length })
  }
  if (unsupported && !prices.length) {
    detachedTerms.push(field(line, 0, line.text.length, { kind: 'unsupported', text: line.text, count: 1 }))
  }

  const sizes = nutrition.test(line.text) ? [] : quantities(line, occupied)
  const reserved = occupied.concat(sizes)
  const nameWords = line.words.flatMap((word) => {
    const letters = Array.from({ length: word.text.length }, (_, index) => {
      const offset = word.start + index
      return reserved.some(({ start, end }) => start <= offset && end > offset) ? ' ' : word.text[index]
    })
    const text = letters.join('').trim()
    return text ? [{ ...word, text }] : []
  })
  const name = nameWords.map((word) => word.text).join(' ').replace(/^[^\p{L}\d]+|[^\p{L}\d)]+$/gu, '')
  const isName = /\p{L}{2}/u.test(name) && !noise.test(name) && !nutrition.test(name) && !unsupported
    && !/(?:\b\d\s*%|\bwhen you buy|\bvalid (?:from|until|to)|\boffer ends|\bends \d|\bsubject to|\bt&cs\b)/i.test(name)
  const heading = isName
    ? { value: name, line, box: union(nameWords.map((word) => word.box)), confidence: Math.min(...nameWords.map((word) => word.confidence)) }
    : undefined
  return { prices, printed, sizes, heading, detachedTerms }
}

function sameQuantity(a: Quantity, b: Quantity): boolean {
  return a.amount === b.amount && a.unit === b.unit
}

function uniqueQuantity(sizes: Field<Quantity>[]): Field<Quantity> | undefined {
  const [first, ...rest] = sizes
  if (first && rest.every((size) => sameQuantity(first.value, size.value))) {
    return sizes.reduce((best, size) => size.confidence > best.confidence ? size : best)
  }
}

export function findPackQuantity(words: Word[]): Quantity | undefined {
  const lines = readLines(words)
  const sizes = lines.flatMap((line) => {
    if (nutrition.test(line.text) || nutrient.test(line.text) || new RegExp(currency, 'i').test(line.text)) return []
    return quantities(line).filter((size) => size.confidence >= 0.75)
  })
  const explicit = sizes.filter((size) => net.test(size.line.text.slice(0, size.start)))
  return uniqueQuantity(explicit.length ? explicit : sizes)?.value
}

function priceDistance(source: Field<unknown>, price: Price): number {
  const measured = distance(source.box, price.box)
  if (source.line === price.line && source.box.x >= price.box.x) return measured * 0.55
  return measured
}

function productHeadings(headings: Field<string>[], prices: Price[], packLines: Set<Line>): Heading[] {
  const products: Heading[] = []
  for (const heading of headings.sort((a, b) => a.box.y - b.box.y)) {
    const previous = nearest(products, ({ last }) => {
      const space = heading.box.y - last.y - last.height
      if (space < -0.002 || space > Math.max(last.height, heading.box.height) * (packLines.has(heading.line) ? 1.1 : 0.7)
        || Math.abs(heading.box.x - last.x) > 0.036) return Infinity
      if (prices.some(({ box }) => center(box) > center(last) && center(box) < center(heading.box)
        && horizontalGap(last, box) <= 0.045)) return Infinity
      return distance(last, heading.box)
    })
    if (previous) {
      previous.value += ` ${heading.value}`
      previous.box = union([previous.box, heading.box])
      previous.last = heading.box
      previous.lines.push(heading.line)
      previous.confidence = Math.max(previous.confidence, heading.confidence)
    } else {
      products.push({ ...heading, lines: [heading.line], last: heading.box })
    }
  }
  return products
}

function resize({ x, y, width, height }: Box, scale: number): Box {
  return { x: x * scale, y: y * scale, width: width * scale, height: height * scale }
}

export function readTags(words: Word[]): Tag[] {
  // The distances below suit tags seen from across an aisle. Shrink a close-up to that size first.
  const heights = words.map((word) => word.box.height).sort((a, b) => a - b)
  const scale = Math.min(1, 0.03 / (heights[heights.length >> 1] || 1))
  const lines = readLines(words.map((word) => ({ ...word, box: resize(word.box, scale) })))
  const coupons = lines.filter(line => /\boff your (?:click|next|shop|order)\b/i.test(line.text))
    .map(line => union(line.words.map(word => word.box)))
  const rows = lines.map(lineFields)
  const prices = rows.flatMap((row) => row.prices).filter(({ box }) => !coupons.some(coupon => (
    center(box) >= coupon.y && box.y < coupon.y + coupon.height * 3 && horizontalGap(coupon, box) <= 0.015
  )))
  const sizes = rows.flatMap((row) => row.sizes)
  const packLines = new Set(sizes.filter(size => size.value.unit === 'each' && size.value.amount > 1).map(size => size.line))
  const headings = productHeadings(rows.flatMap((row) => row.heading ? [row.heading] : []), prices, packLines)
  const headingDistance = (entry: Field<unknown>, heading: Heading) => {
    if (heading.lines.includes(entry.line)) return distance(entry.box, heading.box) * 0.6
    if (horizontalGap(entry.box, heading.box) > 0.06) return Infinity
    return distance(entry.box, heading.box)
  }
  const headingFor = (entry: Field<unknown>) => nearest(headings, (heading) => headingDistance(entry, heading))
  const packs = new Map(headings.flatMap(heading => {
    const pack = uniqueQuantity(sizes.filter(size => heading.lines.includes(size.line) && size.value.unit === 'each'))
    return pack && pack.value.amount > 1 ? [[heading, pack] as const] : []
  }))
  const belowPack = (box: Box, heading: Heading) => {
    const x = Math.abs(box.x - heading.box.x)
    const y = box.y - heading.last.y - heading.last.height
    return x <= 0.03 && y >= 0 ? y + x * 2 : Infinity
  }
  for (const price of prices) price.heading = headingFor(price) ?? nearest([...packs.keys()], heading => {
    if (prices.some(entry => entry !== price && entry.box.y < price.box.y && belowPack(entry.box, heading) < 0.13)) return Infinity
    return belowPack(price.box, heading)
  }, 0.13)

  for (const marker of rows.flatMap((row) => row.detachedTerms)) {
    const owner = headingFor(marker)
    const price = nearest(prices, (entry) => {
      if ((marker.value.kind !== 'unsupported' && entry.value.terms)
        || (owner && entry.heading && owner !== entry.heading)) return Infinity
      return distance(marker.box, entry.box)
    }, 0.1)
    if (!price) continue
    const { kind, text, count } = marker.value
    if (kind === 'ignore') continue
    if (kind === 'unsupported') {
      price.value = { ...price.value, terms: text, uncertain: true }
      continue
    }
    price.value = { ...price.value, kind, terms: text, packCount: count }
    price.confidence = Math.min(price.confidence, marker.confidence)
  }

  for (const unit of rows.flatMap((row) => row.printed)) {
    const closest = headingFor(unit)
    let owner = closest
    if (!closest || closest.box.y >= unit.box.y + unit.box.height) {
      // A unit price can sit closer to the next shelf's heading than its own.
      const priceAbove = nearest(prices, (price) => {
        if ((unit.kind && unit.kind !== price.value.kind) || !price.heading
          || price.box.y >= unit.box.y || price.heading.box.y >= unit.box.y
          || headingDistance(unit, price.heading) >= 0.17) return Infinity
        return priceDistance(unit, price)
      }, 0.085)
      owner = priceAbove?.heading ?? closest
    }
    if (!owner && headings.some((heading) => headingDistance(unit, heading) < 0.17)) continue
    const price = nearest(prices, (entry) => {
      if (unit.kind && unit.kind !== entry.value.kind) return Infinity
      const pack = entry.heading && packs.get(entry.heading)
      if (unit.inferred && (!pack || unit.value.cents >= entry.value.priceCents
        || (entry.line !== unit.line && (unit.box.y <= entry.box.y || Math.abs(unit.box.x - entry.box.x) > 0.03)))) return Infinity
      if (owner && owner !== entry.heading && !(pack && belowPack(unit.box, entry.heading!) < 0.23)) return Infinity
      if (entry.line !== unit.line && horizontalGap(unit.box, entry.box) > 0.045
        && (!entry.heading || horizontalGap(unit.box, entry.heading.box) > 0.045)) return Infinity
      if (owner && owner.lines.length > 1 && entry.box.y < owner.box.y && unit.box.y >= owner.last.y) {
        return Math.min(priceDistance(unit, entry), distance(entry.box, owner.box) + distance(unit.box, owner.last))
      }
      return priceDistance(unit, entry)
    }, 0.155)
    if (!price) continue
    const previous = price.value.printed
    if (previous && (previous.cents !== unit.value.cents || !sameQuantity(previous, unit.value))) {
      price.value.uncertain = true
      continue
    }
    price.value.printed = unit.value
    if (unit.inferred && (unit.inferred === 'unknown' || checkPrice(packs.get(price.heading!)?.value, price.value).status !== 'match')) {
      price.value.uncertain = true
    }
    price.printedBox = unit.box
    price.confidence = Math.min(price.confidence, unit.confidence)
  }

  const sizedFields = sizes.map((size) => ({
    size,
    heading: headings.find(heading => heading.lines.includes(size.line)) ?? headingFor(size),
    price: headings.length ? undefined : nearest(prices, (entry) => distance(size.box, entry.box)),
  }))
  const groups = new Map<Price | Heading, Price[]>()
  for (const price of prices) {
    const sameLineOffer = !price.heading && nearest(prices, (entry) => {
      if (entry === price || entry.heading || entry.value.kind === price.value.kind || entry.line !== price.line) return Infinity
      return distance(price.box, entry.box)
    }, 0.075)
    const key = price.heading ?? (sameLineOffer && sameLineOffer.box.x < price.box.x ? sameLineOffer : price)
    const group = groups.get(key) ?? []
    group.push(price)
    groups.set(key, group)
  }

  return Array.from(groups.values(), (group): Tag => {
    const heading = group[0].heading
    const sizeFields = sizedFields
      .filter((field) => field.heading ? field.heading === heading : field.price && group.includes(field.price))
      .map(({ size }) => size)
    const size = uniqueQuantity(sizeFields)
    const offers = group.map((price) => ({
      ...price.value,
      ...(price.confidence < 0.75 && { uncertain: true }),
    }))
    const boxes = group.flatMap((price) => price.printedBox ? [price.box, price.printedBox] : [price.box])
    if (heading) boxes.push(heading.box)
    if (size) boxes.push(size.box)
    return {
      name: heading?.value ?? '',
      quantity: size?.value,
      offers,
      box: resize(union(boxes), 1 / scale),
      confidence: Math.min(heading?.confidence ?? 1, size?.confidence ?? 1, Math.max(...group.map((price) => price.confidence))),
      uncertain: !heading || sizeFields.length > 0 && !size || new Set(offers.map((offer) => offer.kind)).size !== offers.length,
    }
  }).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
}
