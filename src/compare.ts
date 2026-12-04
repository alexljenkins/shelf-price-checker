import {
  checkPrice, compareUnitPrices, formatQuantity, preferredOffer,
} from './tags';
import type { Offer, Quantity, Tag, Unit } from './tags';

type Item = {
  name: string;
  barcode?: string;
  quantity: Quantity;
  offers: Offer[];
  sourceId?: string;
};

const key = 'shelf-price-checker:trip';
const identity = ({ name, quantity }: Item) => {
  const text = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return `${text}|${quantity.amount}${quantity.unit}`;
};

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export const perUnit = (cents: number, basis: Quantity) => `${money(cents)} / ${formatQuantity(basis)}`;
export const offerName: Record<Offer['kind'], string> = {
  regular: 'Shelf price', special: 'Special', member: 'Member', multibuy: 'Multibuy', was: 'Was',
};

function load(): Item[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '[]') as Item[];
    if (Array.isArray(data)) return data.filter(item => item.name && item.quantity && item.offers?.length);
  } catch {
    // A disabled or cleared store still permits an in-memory trip.
  }
  return [];
}

export function createTrip(onChange: () => void) {
  const items = new Map(load().map(item => [identity(item), item]));
  function confirmed(id: string) {
    const current = items.get(id);
    if (current?.sourceId) return current;
    return [...items.values()].find(item => item.sourceId === id);
  }
  function save() {
    try {
      localStorage.setItem(key, JSON.stringify([...items.values()]));
    } catch {
      // Keep the current trip usable if browser storage is unavailable.
    }
    onChange();
  }

  return {
    get count() { return items.size; },
    confirmed(tag: Tag): Tag {
      if (!tag.name || !tag.quantity) return tag;
      const item = confirmed(identity({ ...tag, quantity: tag.quantity }));
      if (!item) return tag;
      return { ...tag, name: item.name, quantity: item.quantity, offers: item.offers, confidence: 1, uncertain: false };
    },
    record(tag: Tag, previous?: Tag) {
      const { name, quantity, offers } = tag;
      if (!name.trim() || !quantity || !offers.some(offer => offer.kind !== 'was')) return;
      const newItem: Item = { name, quantity, offers };
      const id = identity(newItem);
      const existing = items.get(id);
      const existingConfirmation = confirmed(id);
      if (!previous && existingConfirmation) {
        if (tag.barcode && !existingConfirmation.barcode) {
          existingConfirmation.barcode = tag.barcode;
          save();
        }
        return;
      }
      const barcode = tag.barcode ?? existing?.barcode;
      if (barcode) newItem.barcode = barcode;

      let removed = false;
      if (previous) {
        const previousId = previous.name && previous.quantity
          ? identity({ name: previous.name, quantity: previous.quantity, offers: previous.offers })
          : id;
        newItem.sourceId = items.get(previousId)?.sourceId ?? previousId;
        if (previousId !== id) removed = items.delete(previousId);
      }
      if (!removed && JSON.stringify(existing) === JSON.stringify(newItem)) return;
      items.set(id, newItem);
      save();
    },
    clear() {
      items.clear();
      save();
    },
    render(list: HTMLElement, query: string, dealFilter: string) {
      const terms = query.trim().toLowerCase().split(/\s+/);
      const groups = new Map<Unit, { item: Item; offer: Offer }[]>();
      for (const item of items.values()) {
        if (!terms.every(term => item.name.toLowerCase().includes(term))) continue;
        const { offers } = item;
        const offer = dealFilter === 'deals'
          ? offers.filter(entry => entry.kind !== 'was' && !entry.uncertain)
            .reduce<Offer | undefined>((best, entry) => (
              !best || compareUnitPrices(item.quantity, entry, item.quantity, best) === -1 ? entry : best
            ), undefined)
          : preferredOffer({
            offers: offers.filter(entry => !entry.uncertain && (entry.kind === 'regular' || entry.kind === 'special')),
          });
        if (!offer) continue;
        const group = groups.get(item.quantity.unit) ?? [];
        group.push({ item, offer });
        groups.set(item.quantity.unit, group);
      }
      if (!groups.size) {
        const empty = document.createElement('p');
        empty.className = 'compare-empty';
        empty.textContent = items.size ? 'No products match this search and price filter.' : 'Scan a shelf tag to start comparing.';
        list.replaceChildren(empty);
        return;
      }
      const names: Record<Unit, string> = { g: 'By weight', mL: 'By volume', each: 'By count' };
      const content = document.createDocumentFragment();
      for (const unit of ['g', 'mL', 'each'] as const) {
        const group = groups.get(unit);
        if (!group) continue;
        group.sort((a, b) => compareUnitPrices(a.item.quantity, a.offer, b.item.quantity, b.offer) || a.item.name.localeCompare(b.item.name));
        const title = document.createElement('h3');
        title.className = 'compare-group';
        title.textContent = names[unit];
        content.append(title);
        for (const { item, offer } of group) {
          const row = document.createElement('article');
          row.className = 'compare-row';
          const details = document.createElement('div');
          const name = document.createElement('strong');
          name.textContent = item.name;
          const total = document.createElement('p');
          const quantity = offer.packCount > 1 ? `${offer.packCount} × ${formatQuantity(item.quantity)}` : formatQuantity(item.quantity);
          total.textContent = `${quantity} · ${money(offer.priceCents)} · ${offerName[offer.kind]}`;
          details.append(name, total);
          for (const alternative of item.offers.filter(entry => entry !== offer)) {
            const summary = document.createElement('p');
            summary.className = 'offer-note';
            const value = checkPrice(item.quantity, { ...alternative, printed: undefined });
            summary.textContent = `${offerName[alternative.kind]} ${money(alternative.priceCents)}`
              + (value.basis && value.calculatedCents !== undefined ? ` · ${perUnit(value.calculatedCents, value.basis)}` : '');
            details.append(summary);
          }
          const unitPrice = document.createElement('strong');
          unitPrice.className = 'compare-unit';
          const value = checkPrice(item.quantity, { ...offer, printed: undefined });
          if (value.basis && value.calculatedCents !== undefined) unitPrice.textContent = perUnit(value.calculatedCents, value.basis);
          row.append(details, unitPrice);
          content.append(row);
        }
      }
      list.replaceChildren(content);
    },
  };
}
