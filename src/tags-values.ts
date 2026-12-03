import type { Quantity } from './tags'

export const quantityUnits = '(?:each|kg|mg|ml|cl|g|lit(?:re|er)s?|l|ea|pk|pack|pieces?|pc)'
const quantityPattern = new RegExp(
  `^(?:(\\d+)\\s*[x×]\\s*)?(\\d+(?:[.,]\\d+)?)\\s*(${quantityUnits})$`, 'i',
)

export function parseQuantity(value: string): Quantity | undefined {
  const cleaned = value.trim()
  if (/^(?:each|ea)$/i.test(cleaned)) return { amount: 1, unit: 'each' }
  const match = cleaned.match(quantityPattern)
  if (!match) return

  const [, count = '1', amount, suffix] = match
  const unit = suffix.toLowerCase().replace(/^lit(?:re|er)s?$/, 'l')
  const scale = ({ kg: 3, mg: -3, l: 3, cl: 1 } as Record<string, number>)[unit] ?? 0
  const [whole, decimal = ''] = amount.replace(',', '.').split('.')
  const digits = BigInt(whole + decimal) * BigInt(count)
  const normalized = Number(`${digits}e${scale - decimal.length}`)
  if (!Number.isFinite(normalized) || normalized <= 0) return
  if (['g', 'kg', 'mg'].includes(unit)) return { amount: normalized, unit: 'g' }
  if (['ml', 'l', 'cl'].includes(unit)) return { amount: normalized, unit: 'mL' }
  if (Number.isSafeInteger(normalized)) return { amount: normalized, unit: 'each' }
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
