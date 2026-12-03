import { mapSourceBox } from './capture';
import { money, perUnit } from './compare';
import type { Annotation } from './capture';
import type { Box, Reading } from './scanner';
import { checkTag, preferredOffer } from './tags';
import type { Tag } from './tags';

const overlaps = (a: Box, b: Box) => (
  a.x < b.x + b.width && a.x + a.width > b.x
  && a.y < b.y + b.height && a.y + a.height > b.y
);

function tagDetails(tag: Tag) {
  const offer = preferredOffer(tag);
  const check = offer ? checkTag(tag, offer) : undefined;
  const value = check?.basis && check.calculatedCents !== undefined
    ? perUnit(check.calculatedCents, check.basis)
    : offer ? money(offer.priceCents) : '';
  const mismatch = check?.status === 'mismatch';
  const known = check?.status === 'match' || mismatch;
  const label = known ? value : offer ? `Check ${money(offer.priceCents)}` : 'Check tag';
  const result: Annotation['result'] = mismatch ? 'mismatch' : known ? 'match' : 'unverified';
  return { label, mismatch, result };
}

export function annotationsFor(tags: Tag[]): Annotation[] {
  return tags.map(tag => {
    const { label, mismatch, result } = tagDetails(tag);
    return { box: tag.box, result, label: `${tag.name || 'Shelf tag'} · ${mismatch ? 'Calculated ' : ''}${label}` };
  });
}

export function displayOverlays(
  layer: HTMLElement,
  tags: Tag[],
  size: Pick<Reading, 'width' | 'height'>,
  fit: 'contain' | 'cover',
  onReview: (tag: Tag) => void,
) {
  const width = layer.clientWidth;
  const height = layer.clientHeight;
  const entries = tags.map(tag => ({
    tag, box: mapSourceBox(tag.box, size.width, size.height, width, height, fit),
  })).filter(({ box }) => overlaps(box, { x: 0, y: 0, width, height }));
  const occupied = entries.map(entry => entry.box);
  const content = document.createDocumentFragment();

  for (const [index, { tag, box }] of entries.entries()) {
    const { label, mismatch, result } = tagDetails(tag);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tag-overlay';
    button.dataset.result = result;
    button.setAttribute('aria-label', `${tag.name || 'Shelf tag'} · ${mismatch ? 'Unit price mismatch. Calculated ' : ''}${label}`);
    button.style.left = `${box.x}px`;
    button.style.top = `${box.y}px`;
    button.style.width = `${box.width}px`;
    button.style.height = `${box.height}px`;
    button.addEventListener('click', () => onReview(tag));
    content.append(button);

    const widthNeeded = Math.min(width - 16, Math.max(110, label.length * 8.4 + 28));
    const x = Math.max(8, Math.min(box.x, width - widthNeeded - 8));
    const positions = [box.y - 40, box.y + box.height + 8];
    const captionBox = positions.map(y => ({ x, y, width: widthNeeded, height: 32 }))
      .find(candidate => candidate.y >= 8 && candidate.y + candidate.height <= height - 8
        && !occupied.some(other => overlaps(other, candidate)));
    if (!captionBox) continue;

    occupied.push(captionBox);
    const caption = document.createElement('span');
    caption.className = 'tag-caption';
    caption.dataset.result = button.dataset.result;
    caption.setAttribute('aria-hidden', 'true');
    caption.textContent = mismatch ? `!  ${label}` : label;
    caption.style.left = `${captionBox.x}px`;
    caption.style.top = `${captionBox.y}px`;
    caption.style.maxWidth = `${captionBox.width}px`;
    caption.style.zIndex = String(index + 1);
    content.append(caption);
  }
  layer.replaceChildren(content);
}
