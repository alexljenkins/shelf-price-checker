import { money, offerName, perUnit } from './compare';
import { checkTag, parseMoney, parseQuantity, formatQuantity } from './tags';
import type { Offer, Quantity, Tag } from './tags';

export const manualTag: Tag = {
  name: '',
  box: { x: 0, y: 0, width: 0, height: 0 },
  offers: [],
  confidence: 0,
};

function makeInput(form: HTMLFormElement, label: string, value: string, placeholder = '', required = false) {
  const field = document.createElement('label');
  const input = document.createElement('input');
  field.textContent = label;
  input.value = value;
  input.placeholder = placeholder;
  input.required = required;
  input.autocomplete = 'off';
  field.append(input);
  form.append(field);
  return input;
}

export function renderReview(
  container: HTMLElement,
  tag: Tag,
  packQuantity: Quantity | undefined,
  onSave: (tag: Tag) => void,
  onScanPack?: () => void,
) {
  const form = document.createElement('form');
  form.className = 'review-form';
  const offers = tag.offers.length ? tag.offers : [{ kind: 'regular', priceCents: 0, packCount: 1 } as Offer];
  let selected = Math.max(0, offers.findIndex(offer => offer.kind !== 'was'));
  const title = document.createElement('p');
  title.className = 'review-result';
  form.append(title);
  const name = makeInput(form, 'Product', tag.name, 'Coffee beans', true);
  const quantity = makeInput(form, 'Pack size', packQuantity || tag.quantity ? formatQuantity((packQuantity ?? tag.quantity)!) : '', '250 g', true);
  const offerSelect = document.createElement('select');
  if (tag.offers.length > 1) {
    const label = document.createElement('label');
    label.textContent = 'Offer';
    for (const [index, offer] of tag.offers.entries()) {
      offerSelect.add(new Option(`${offerName[offer.kind]} · ${money(offer.priceCents)}`, String(index)));
    }
    offerSelect.value = String(selected);
    label.append(offerSelect);
    form.append(label);
  }

  const total = makeInput(form, 'Selling price', '', '$10.00', true);
  total.inputMode = 'decimal';
  const printed = makeInput(form, 'Printed unit price', '', '$3.20', false);
  printed.inputMode = 'decimal';
  const basis = makeInput(form, 'Unit price basis', '', '100 g', false);
  const terms = document.createElement('p');
  terms.className = 'offer-note';
  form.append(terms);
  const message = document.createElement('p');
  message.className = 'review-error';
  message.setAttribute('aria-live', 'polite');
  form.append(message);

  function fillOffer() {
    const offer = offers[selected];
    const check = checkTag(tag, offer);
    total.value = tag.offers.length ? money(offer.priceCents) : '';
    printed.value = offer.printed ? money(offer.printed.cents) : '';
    basis.value = offer.printed ? formatQuantity(offer.printed) : '';
    terms.textContent = offer.terms ?? '';
    terms.hidden = !offer.terms;
    title.textContent = packQuantity
      ? 'Pack size read. Confirm it belongs to this shelf tag.'
      : check.status === 'mismatch' && check.basis && check.calculatedCents !== undefined
        ? `Unit price mismatch. Calculated ${perUnit(check.calculatedCents, check.basis)}.`
        : tag.name ? check.reason ?? 'Check the values against the shelf tag.' : 'Enter the values from the shelf tag.';
  }
  fillOffer();
  offerSelect.addEventListener('change', () => {
    selected = Number(offerSelect.value);
    fillOffer();
  });

  const controls = document.createElement('div');
  controls.className = 'review-actions';
  if (onScanPack) {
    const scan = document.createElement('button');
    scan.type = 'button';
    scan.textContent = 'Scan pack';
    scan.addEventListener('click', onScanPack);
    controls.append(scan);
  }
  const save = document.createElement('button');
  save.type = 'submit';
  save.textContent = 'Save to Compare';
  controls.append(save);
  form.append(controls);

  form.addEventListener('submit', event => {
    event.preventDefault();
    const product = name.value.trim();
    const size = parseQuantity(quantity.value);
    const cents = parseMoney(total.value);
    const printedCents = printed.value.trim() ? parseMoney(printed.value) : undefined;
    const unitBasis = parseQuantity(basis.value.trim().toLowerCase() === 'each' ? '1 each' : basis.value);
    if (!product || !size || cents === undefined) {
      message.textContent = 'Enter a product, valid pack size and selling price.';
      return;
    }
    if (printed.value.trim() && (printedCents === undefined || !unitBasis || unitBasis.unit !== size.unit)) {
      message.textContent = 'Enter a valid printed price and a basis that matches the pack size.';
      return;
    }
    const offer = {
      ...offers[selected],
      priceCents: cents,
      printed: printedCents !== undefined && unitBasis ? { ...unitBasis, cents: printedCents } : undefined,
      uncertain: false,
    };
    onSave({
      ...tag, name: product, quantity: size, confidence: 1, uncertain: false,
      offers: offers.map((entry, index) => index === selected ? offer : entry),
    });
  });
  container.replaceChildren(form);
}
