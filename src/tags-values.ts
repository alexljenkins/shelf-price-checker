import type { Quantity } from './tags'

const countUnits = 'each|ea|pk|packs?|items?|pieces?|pcs?|count|ct'
const weightUnits = 'kilograms?|milligrams?|grams?|kg|mg|g|ounces?|oz'
const volumeUnits = 'millilit(?:re|er)s?|mls?|cl|lit(?:re|er)s?|l|fl\\.?\\s*(?:oz|ounces?)'
export const quantityUnits = `(?:${countUnits}|${weightUnits}|${volumeUnits})`
const countUnit = new RegExp(`^(?:${countUnits})$`, 'i')
const quantityPattern = new RegExp(
  `^(?:(\\d+)\\s*[x×]\\s*)?(\\d+(?:[.,]\\d+)?)\\s*(${quantityUnits})$`, 'i',
)

export function parseQuantity(value: string): Quantity | undefined {
  const cleaned = value.trim()
  if (countUnit.test(cleaned)) return { amount: 1, unit: 'each' }
  const match = cleaned.match(quantityPattern)
  if (!match) return

  const [, count = '1', amount, suffix] = match
  const unit = suffix.toLowerCase()
  const [factor, scale, base] = /^fl/.test(unit) ? [295735295625n, -10, 'mL'] as const
    : /^(?:oz|ounces?)$/.test(unit) ? [28349523125n, -9, 'g'] as const
    : /^(?:kg|kilograms?)$/.test(unit) ? [1n, 3, 'g'] as const
    : /^(?:mg|milligrams?)$/.test(unit) ? [1n, -3, 'g'] as const
    : /^g/.test(unit) ? [1n, 0, 'g'] as const
    : /^(?:l|lit(?:re|er)s?)$/.test(unit) ? [1n, 3, 'mL'] as const
    : /^cl$/.test(unit) ? [1n, 1, 'mL'] as const
    : /^m/.test(unit) ? [1n, 0, 'mL'] as const
    : [1n, 0, 'each'] as const
  const [whole, decimal = ''] = amount.replace(',', '.').split('.')
  const digits = BigInt(whole + decimal) * BigInt(count) * factor
  const normalized = Number(`${digits}e${scale - decimal.length}`)
  if (!Number.isFinite(normalized) || normalized <= 0) return
  if (base !== 'each' || Number.isSafeInteger(normalized)) return { amount: normalized, unit: base }
}

export function parseMoney(value: string): number | undefined {
  const cents = value.trim().match(/^(\d+)\s*[¢c]$/i)
  const dollars = value.trim().match(/^\$?\s*(\d+)(?:\s*\.\s*(\d{1,2}))?$/)
  const result = cents ? Number(cents[1]) : dollars ? Number(dollars[1] + (dollars[2] ?? '').padEnd(2, '0')) : NaN
  if (Number.isSafeInteger(result)) return result
}

export function formatQuantity({ amount, unit }: Quantity): string {
  if (unit === 'each') return amount === 1 ? 'each' : `${amount} each`
  if (amount >= 1000) return `${amount / 1000} ${unit === 'g' ? 'kg' : 'L'}`
  return `${amount} ${unit}`
}
