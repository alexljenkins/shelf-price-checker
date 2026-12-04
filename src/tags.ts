import type { Box, Word } from './scanner'
import { readTags } from './tags-ocr'
export { findPackQuantity } from './tags-ocr'
export { formatQuantity, parseMoney, parseQuantity } from './tags-values'

export type Unit = 'g' | 'mL' | 'each'
export type Quantity = { amount: number; unit: Unit }
export type PrintedPrice = Quantity & { cents: number }

export type Offer = {
  kind: 'regular' | 'special' | 'member' | 'multibuy' | 'was'
  priceCents: number
  packCount: number
  printed?: PrintedPrice
  terms?: string
  uncertain?: boolean
}

export type Tag = {
  name: string
  barcode?: string
  quantity?: Quantity
  offers: Offer[]
  box: Box
  confidence: number
  uncertain?: boolean
}

export type PriceCheck = {
  status: 'match' | 'mismatch' | 'unverified'
  calculatedCents?: number
  basis?: Quantity
  reason?: string
}

export function parseTags(words: Word[]): Tag[] {
  return readTags(words)
}

function asFraction(number: number): [bigint, bigint] {
  const [coefficient, exponent = '0'] = number.toString().split('e')
  const [whole, decimal = ''] = coefficient.split('.')
  const precision = decimal.length - Number(exponent)
  const integer = BigInt(whole + decimal)
  return precision < 0
    ? [integer * 10n ** BigInt(-precision), 1n]
    : [integer, 10n ** BigInt(precision)]
}

function unitPrice(quantity: Quantity, offer: Offer, basis: Quantity): [bigint, bigint] | undefined {
  if (quantity.unit !== basis.unit || !Number.isFinite(quantity.amount) || quantity.amount <= 0
    || !Number.isFinite(basis.amount) || basis.amount <= 0
    || !Number.isSafeInteger(offer.priceCents) || offer.priceCents < 0
    || !Number.isSafeInteger(offer.packCount) || offer.packCount < 1) return

  const [amount, divisor] = asFraction(quantity.amount)
  const [basisAmount, basisDivisor] = asFraction(basis.amount)
  return [BigInt(offer.priceCents) * basisAmount * divisor, amount * BigInt(offer.packCount) * basisDivisor]
}

export function checkPrice(quantity: Quantity | undefined, offer: Offer, verified = true): PriceCheck {
  if (!quantity) return { status: 'unverified', reason: 'Enter the pack size.' }

  const { printed } = offer
  const basis = {
    amount: printed?.amount ?? ({ g: 100, mL: 1000, each: 1 })[quantity.unit],
    unit: printed?.unit ?? quantity.unit,
  }
  const price = unitPrice(quantity, offer, basis)
  if (!price) {
    const reason = quantity.unit === basis.unit ? 'Check the price and pack size.' : 'Check that the pack size and unit price measure the same thing.'
    return { status: 'unverified', reason }
  }

  const [numerator, denominator] = price
  const calculatedCents = Number((numerator * 2n + denominator) / (denominator * 2n))
  if (!Number.isSafeInteger(calculatedCents)) return { status: 'unverified', reason: 'Check the price and pack size.' }
  const calculation = { calculatedCents, basis }

  if (!printed) return { ...calculation, status: 'unverified', reason: 'Enter the printed unit price.' }
  if (!verified || !Number.isSafeInteger(printed.cents) || printed.cents < 0) {
    return { ...calculation, status: 'unverified', reason: 'Confirm the tag values and offer.' }
  }
  return { ...calculation, status: calculatedCents === printed.cents ? 'match' : 'mismatch' }
}

export function checkTag(tag: Tag, offer: Offer): PriceCheck {
  return checkPrice(tag.quantity, offer, tag.confidence >= 0.75 && !tag.uncertain && !offer.uncertain && offer.kind !== 'was')
}

export function preferredOffer(tag: Pick<Tag, 'offers'>): Offer | undefined {
  const priority: Offer['kind'][] = ['special', 'regular', 'member', 'multibuy']
  for (const kind of priority) {
    const offer = tag.offers.find((entry) => entry.kind === kind)
    if (offer) return offer
  }
}

export function compareUnitPrices(
  aQuantity: Quantity, aOffer: Offer, bQuantity: Quantity, bOffer: Offer,
): number | undefined {
  const basis = { amount: 1, unit: aQuantity.unit }
  const a = unitPrice(aQuantity, aOffer, basis)
  const b = unitPrice(bQuantity, bOffer, basis)
  if (!a || !b) return
  const left = a[0] * b[1]
  const right = b[0] * a[1]
  return left < right ? -1 : left > right ? 1 : 0
}
