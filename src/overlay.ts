import { money, perUnit } from './compare';
import type { Annotation } from './capture';
import { checkTag, formatQuantity, preferredOffer } from './tags';
import type { Tag } from './tags';

function tagDetails(tag: Tag) {
  const offer = preferredOffer(tag);
  const check = offer ? checkTag(tag, offer) : undefined;
  const calculated = check?.basis && check.calculatedCents !== undefined
    ? perUnit(check.calculatedCents, check.basis)
    : undefined;
  const result = check?.status ?? 'unverified';
  const shelfPrice = offer ? money(offer.priceCents) : undefined;
  const printed = offer?.printed ? perUnit(offer.printed.cents, offer.printed) : undefined;
  const size = tag.quantity ? formatQuantity(tag.quantity) : undefined;
  const label = result === 'unverified' ? (shelfPrice ? `Check ${shelfPrice}` : 'Check tag') : calculated ?? '';
  return { name: tag.name || 'Shelf tag', result, label, shelfPrice, size, printed, calculated };
}

export function annotationsFor(tags: Tag[]): Annotation[] {
  return tags.map(tag => {
    const { name, label, result } = tagDetails(tag);
    return { box: tag.box, result, label: `${name} · ${result === 'mismatch' ? 'Calculated ' : ''}${label}` };
  });
}

export function displayScanResults(list: HTMLElement, tags: Tag[], onReview: (index: number) => void) {
  const details = tags.map(tagDetails);
  const key = JSON.stringify(details);
  if (list.dataset.values === key) return;
  list.dataset.values = key;
  const scroll = list.scrollLeft;
  const content = document.createDocumentFragment();
  for (const [index, detail] of details.entries()) {
    const { name, result, label, shelfPrice, size, printed, calculated } = detail;
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'scan-result';
    button.dataset.result = result;
    button.setAttribute('aria-label', `${name} · ${result === 'mismatch' ? 'Unit price mismatch. Calculated ' : ''}${label}`);
    button.setAttribute('aria-describedby', `scan-values-${index}`);
    button.addEventListener('click', () => onReview(index));

    const header = document.createElement('span');
    header.className = 'scan-result-header';
    const title = document.createElement('strong');
    title.className = 'scan-result-name';
    title.textContent = name;
    const verdict = document.createElement('span');
    verdict.className = 'scan-verdict';
    verdict.textContent = { match: 'Matches', mismatch: 'Mismatch', unverified: 'Check details' }[result];
    header.append(title, verdict);

    const values = document.createElement('span');
    values.className = 'scan-values';
    values.id = `scan-values-${index}`;
    const fields = [
      ['Shelf price', shelfPrice], ['Pack size', size], ['Printed unit price', printed], ['Calculated unit price', calculated],
    ] as const;
    for (const [label, value] of fields) {
      const field = document.createElement('span');
      const valueLabel = document.createElement('span');
      valueLabel.className = 'scan-value-label';
      valueLabel.textContent = label;
      const amount = document.createElement('strong');
      amount.textContent = value ?? 'Not read';
      field.append(valueLabel, amount);
      values.append(field);
    }

    button.append(header, values);
    item.append(button);
    content.append(item);
  }
  list.replaceChildren(content);
  list.scrollLeft = scroll;
}
