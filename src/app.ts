import { createBarcodeReader, createProductLookup } from './barcode';
import { capturePhoto, snapshotFrame } from './capture';
import { createTrip } from './compare';
import { annotationsFor, displayScanResults } from './overlay';
import { manualTag, renderReview } from './review';
import { createScanner } from './scanner';
import { createScannerSetup } from './scanner-setup';
import { checkTag, findPackQuantity, formatQuantity, parseTags, preferredOffer } from './tags';
import type { Reading } from './scanner';
import type { Quantity, Tag } from './tags';

function element<T extends HTMLElement>(id: string): T {
  const match = document.getElementById(id);
  if (!match) throw new Error(`Missing #${id}`);
  return match as T;
}

const camera = element<HTMLVideoElement>('camera');
const photo = element<HTMLImageElement>('photo-preview');
const viewfinder = element('viewfinder');
const results = element('scan-results');
const resultList = element('scan-result-list');
const resultsEmpty = element('scan-results-empty');
const cameraStart = element<HTMLButtonElement>('camera-start');
const resume = element<HTMLButtonElement>('resume-camera');
const shutter = element<HTMLButtonElement>('shutter');
const status = element('scanner-status');
const torch = element<HTMLButtonElement>('torch');
const photoInput = element<HTMLInputElement>('photo-input');
const compare = element<HTMLDialogElement>('compare');
const search = element<HTMLInputElement>('compare-query');
const list = element('compare-list');
const compareCount = element('compare-count');
const deals = document.querySelector<HTMLSelectElement>('#compare-deals');
const review = element<HTMLDialogElement>('review');
const reviewBody = element('review-body');
const capturePreview = element<HTMLDialogElement>('capture-preview');
const captureImage = element<HTMLImageElement>('capture-image');
const captureThumb = element<HTMLImageElement>('capture-thumb');
const captureDownload = element<HTMLAnchorElement>('capture-download');
const flash = element('capture-flash');
const barcodeStrip = element('barcode-lock');
const barcodeProduct = element('barcode-product');
const readBarcodes = createBarcodeReader();
const lookupProduct = createProductLookup();
type BarcodeLock = { code: string; abort: AbortController; product: ReturnType<typeof lookupProduct> };

let source: 'idle' | 'camera' | 'photo' = 'idle';
let tags: Tag[] = [];
let changing = 0;
let captureUrl: string | undefined;
let photoUrl: string | undefined;
let packTag: Tag | undefined;
let takingPhoto = false;
let sessionOpen = true;
let barcodeLock: BarcodeLock | undefined;
let barcodeTimer: number | undefined;
let readingBarcode = false;
let dismissedBarcode: string | undefined;

function announce(text: string) {
  if (status.textContent !== text) status.textContent = text;
}

function renderCompare() {
  compareCount.textContent = String(trip.count);
  if (compare.open) trip.render(list, search.value, deals?.value ?? 'shelf');
}

const trip = createTrip(renderCompare);
const scanner = createScanner(camera, {
  onReading: reading => {
    if (source === 'camera' && !packTag && !barcodeLock && !takingPhoto && sessionOpen) applyReading(reading);
  },
  onStatus: message => {
    if ((source === 'camera' || source === 'photo') && !packTag && !barcodeLock) announce(message);
  },
  onCameraEnded: () => {
    ++changing;
    resetReading();
    present('idle');
    announce('Camera stopped. Tap Start camera to scan again.');
  },
});
const setupScanner = createScannerSetup(element<HTMLDialogElement>('scanner-setup'), scanner.prepare);

function renderResults() {
  results.hidden = source === 'idle' || (!!barcodeLock && !tags.length);
  resultsEmpty.hidden = tags.length > 0;
  resultsEmpty.textContent = source === 'photo' ? 'Results from this photo appear here.' : 'Aim at the shelf label.';
  displayScanResults(resultList, tags, index => openReview(tags[index]));
}

const tagCount = (read: Tag[]) => read.length === 1 ? '1 tag read' : `${read.length} tags read`;

function applyReading(reading: Reading, read = parseTags(reading.words).map(trip.confirmed), save = true) {
  if (read.length || source === 'photo') {
    tags = read;
    renderResults();
  }
  if (save) recordTags(read);
  if (read.length) announce(tagCount(read));
  else if (reading.words.some(word => word.confidence >= 60)) announce('No shelf price found. Fit the whole label in view.');
  else announce(source === 'photo' ? 'No label read. Try a closer photo.' : 'Aim at a shelf label');
  return read;
}

function recordTags(scanned: Tag[]) {
  for (const tag of scanned) {
    const offer = preferredOffer(tag);
    if (tag.confidence >= 0.75 && !tag.uncertain && offer && !offer.uncertain) trip.record(tag);
  }
}

function present(next: typeof source) {
  source = next;
  viewfinder.dataset.source = next;
  document.body.dataset.source = next;
  camera.hidden = next !== 'camera';
  photo.hidden = next !== 'photo';
  renderResults();
  resume.hidden = next !== 'photo';
  cameraStart.hidden = next !== 'idle';
  shutter.disabled = next === 'idle';
  torch.disabled = next !== 'camera' || !scanner.supportsTorch();
  torch.hidden = torch.disabled;
  if (torch.disabled) torch.setAttribute('aria-pressed', 'false');
  queueBarcode();
}

function resetReading() {
  packTag = undefined;
  tags = [];
  renderResults();
}

function updateScanning() {
  if (source === 'camera') {
    if (packTag || barcodeLock || review.open || compare.open || capturePreview.open || document.hidden) scanner.pause();
    else scanner.resume();
  }
  queueBarcode();
}

function barcodeActive() {
  return sessionOpen && source === 'camera' && !barcodeLock && !takingPhoto && !packTag
    && !compare.open && !review.open && !capturePreview.open && !document.hidden;
}

function queueBarcode(delay = 600) {
  if (!barcodeActive()) {
    window.clearTimeout(barcodeTimer);
    barcodeTimer = undefined;
    return;
  }
  if (barcodeTimer !== undefined || readingBarcode) return;
  barcodeTimer = window.setTimeout(async () => {
    barcodeTimer = undefined;
    if (!barcodeActive() || camera.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      queueBarcode();
      return;
    }
    readingBarcode = true;
    const operation = changing;
    let next = 600;
    try {
      const codes = await readBarcodes(camera);
      if (operation !== changing || !barcodeActive()) return;
      if (dismissedBarcode && !codes.includes(dismissedBarcode)) dismissedBarcode = undefined;
      if (codes.length === 1 && codes[0] !== dismissedBarcode) lockBarcode(codes[0]);
    } catch {
      next = 3_000;
    } finally {
      readingBarcode = false;
      queueBarcode(next);
    }
  }, delay);
}

function lockBarcode(code: string) {
  const abort = new AbortController();
  const product = lookupProduct(code, abort.signal);
  const lock = { code, abort, product };
  barcodeLock = lock;
  barcodeProduct.textContent = `${code} · Looking up product…`;
  barcodeStrip.hidden = false;
  tags = [];
  renderResults();
  updateScanning();
  announce('Barcode locked. Take a price photo.');
  void product.then(result => {
    if (barcodeLock !== lock) return;
    const name = result?.name ?? (result ? code : `Barcode ${code} · No listing`);
    const size = result?.quantity ? ` · ${formatQuantity(result.quantity)}` : '';
    barcodeProduct.textContent = `${name}${size} · Take a price photo`;
  }, () => {
    if (barcodeLock === lock) barcodeProduct.textContent = `Barcode ${code} · Lookup unavailable · Take a price photo`;
  });
}

function unlockBarcode() {
  if (!barcodeLock) return;
  dismissedBarcode = barcodeLock.code;
  barcodeLock.abort.abort();
  barcodeLock = undefined;
  barcodeStrip.hidden = true;
  renderResults();
  updateScanning();
}

async function applyPhotoReading(reading: Reading, operation: number, lock?: BarcodeLock) {
  let read = parseTags(reading.words);
  if (lock && barcodeLock === lock && read.length === 1 && preferredOffer(read[0])) {
    const product = await lock.product.catch(() => null);
    if (operation !== changing) return read;
    if (barcodeLock === lock) {
      const [tag] = read;
      const quantity = tag.quantity ?? product?.quantity;
      const conflict = tag.quantity && product?.quantity
        && (tag.quantity.unit !== product.quantity.unit || tag.quantity.amount !== product.quantity.amount);
      const paired = {
        ...tag, barcode: lock.code, name: product?.name || tag.name || `Barcode ${lock.code}`, quantity,
        uncertain: !!conflict || !!(tag.uncertain && (tag.name || tag.offers.length > 1 || !product?.name)),
      };
      if (!tag.quantity && paired.offers.some(offer => checkTag(paired, offer).status === 'mismatch')) paired.uncertain = true;
      read = [paired];
      unlockBarcode();
    }
  }
  if (!lock) read = read.map(trip.confirmed);
  if (operation === changing) applyReading(reading, read, !lock || !!read[0]?.barcode);
  return read;
}

async function startCamera() {
  if (!await setupScanner()) return;
  const operation = ++changing;
  resetReading();
  present('camera');
  shutter.disabled = true;
  announce('Opening camera');
  try {
    await scanner.start();
    if (operation !== changing) return;
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photoUrl = undefined;
    present('camera');
    updateScanning();
  } catch (error) {
    if (operation !== changing) return;
    present('idle');
    const denied = error instanceof DOMException && error.name === 'NotAllowedError';
    const insecure = error instanceof DOMException && error.name === 'SecurityError';
    announce(insecure ? 'Open the HTTPS page to use your camera.' : denied
      ? 'Camera access denied. Change your browser settings or open a photo.'
      : 'Camera unavailable. Open a photo or try again.');
  }
}

async function openPhoto(url: string, objectUrl?: string) {
  if (!await setupScanner()) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    return;
  }
  const operation = ++changing;
  const lock = objectUrl ? barcodeLock : undefined;
  scanner.stop();
  resetReading();
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = objectUrl;
  present('photo');
  shutter.disabled = true;
  announce('Reading photo');
  try {
    photo.src = url;
    await photo.decode();
    if (operation !== changing) return;
    const reading = await scanner.read(photo);
    if (operation === changing) {
      const read = await applyPhotoReading(reading, operation, lock);
      if (operation !== changing) return;
      shutter.disabled = false;
      if (lock && barcodeLock === lock) announce('Barcode locked. Open a photo with one price tag.');
      if (objectUrl && !lock && !read.length && !barcodeLock) {
        const codes = await readBarcodes(photo).catch(() => []);
        if (operation === changing && codes.length === 1) lockBarcode(codes[0]);
      }
    }
  } catch {
    if (operation !== changing) return;
    shutter.disabled = !photo.naturalWidth;
    announce('Could not read this photo. Try another or enter the numbers.');
  }
}

function openReview(tag: Tag, pack?: Quantity) {
  renderReview(reviewBody, tag, pack, adjusted => {
    trip.record(adjusted, tag);
    const index = tags.indexOf(tag);
    if (index !== -1) {
      tags[index] = adjusted;
      renderResults();
    }
    review.close();
    announce('Saved to Compare');
  }, source === 'camera' && !!tag.offers.length ? () => {
    packTag = tag;
    tags = [];
    renderResults();
    review.close();
    updateScanning();
    announce('Aim at the net weight or volume, then tap the shutter');
  } : undefined);
  if (!review.open) review.showModal();
  updateScanning();
}

function animateCapture() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  flash.getAnimations().forEach(animation => animation.cancel());
  flash.animate([{ opacity: 0.58 }, { opacity: 0 }], { duration: 165, easing: 'ease-out' });
}

async function checkPack(tag: Tag) {
  packTag = undefined;
  shutter.disabled = true;
  announce('Reading pack size');
  const operation = changing;
  try {
    const reading = await scanner.read(snapshotFrame(camera));
    if (operation !== changing) return;
    const quantity = findPackQuantity(reading.words);
    openReview(tag, quantity);
    if (!quantity) announce('Pack size unclear. Enter it from the pack.');
  } catch {
    if (operation !== changing) return;
    openReview(tag);
    announce('Pack size unclear. Enter it from the pack.');
  } finally {
    if (operation === changing) shutter.disabled = false;
  }
}

async function takePhoto() {
  if (takingPhoto || source === 'idle') return;
  animateCapture();
  if (packTag) {
    await checkPack(packTag);
    return;
  }
  takingPhoto = true;
  const lock = barcodeLock;
  const operation = changing;
  queueBarcode();
  try {
    const frame = snapshotFrame(source === 'camera' ? camera : photo);
    let capturedTags = source === 'photo' ? tags : [];
    if (source === 'camera') {
      announce('Photo taken. Checking tags');
      try {
        const reading = await scanner.read(frame);
        capturedTags = operation === changing
          ? await applyPhotoReading(reading, operation, lock) : parseTags(reading.words).map(trip.confirmed);
      } catch {
        // An unreadable frame can still be saved as a photo.
      }
    }
    const blob = await capturePhoto(frame, annotationsFor(capturedTags));
    const url = URL.createObjectURL(blob);
    if (captureUrl) URL.revokeObjectURL(captureUrl);
    captureUrl = url;
    captureThumb.src = url;
    captureThumb.hidden = false;
    captureImage.src = url;
    captureDownload.href = url;
    captureDownload.download = `shelf-check-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`;
    const button = captureThumb.closest('button');
    if (button) {
      button.disabled = false;
      button.hidden = false;
    }
    if (operation === changing) {
      if (lock && barcodeLock === lock) announce('Barcode locked. Take a photo with one price tag.');
      else announce(capturedTags.length ? `Photo captured. ${tagCount(capturedTags)}` : 'Photo captured. No price tag read.');
    }
  } catch {
    if (operation === changing) announce('Could not capture this frame. Try again.');
  } finally {
    takingPhoto = false;
    queueBarcode();
  }
}

cameraStart.addEventListener('click', () => void startCamera());
resume.addEventListener('click', () => void startCamera());
element('model-button').addEventListener('click', async () => {
  ++changing;
  scanner.stop();
  resetReading();
  present('idle');
  announce('Camera is off');
  await setupScanner(true);
});
shutter.addEventListener('click', () => void takePhoto());
element('barcode-unlock').addEventListener('click', () => {
  unlockBarcode();
  (source === 'camera' ? shutter : element<HTMLButtonElement>('photo-button')).focus();
  announce('Barcode unlocked');
});
element('photo-button').addEventListener('click', () => photoInput.click());
element('sample-button').addEventListener('click', () => void openPhoto(`${import.meta.env.BASE_URL}sample-shelf.png`));
photoInput.addEventListener('change', () => {
  const file = photoInput.files?.[0];
  photoInput.value = '';
  if (file) {
    const url = URL.createObjectURL(file);
    void openPhoto(url, url);
  }
});
torch.addEventListener('click', async () => {
  try {
    torch.setAttribute('aria-pressed', String(await scanner.toggleTorch()));
  } catch {
    announce('The camera light is unavailable');
  }
});

element('compare-button').addEventListener('click', () => {
  compare.showModal();
  renderCompare();
  updateScanning();
});
search.addEventListener('input', renderCompare);
deals?.addEventListener('change', renderCompare);
element('compare-close').addEventListener('click', () => compare.close());
element('clear-trip').addEventListener('click', () => {
  if (!trip.count || !confirm('Clear scanned items from this trip?')) return;
  ++changing;
  scanner.stop();
  unlockBarcode();
  resetReading();
  present('idle');
  trip.clear();
  announce('Trip cleared');
});
element('review-close').addEventListener('click', () => review.close());
document.getElementById('manual-button')?.addEventListener('click', () => openReview(manualTag));
element('capture-close').addEventListener('click', () => capturePreview.close());
(captureThumb.closest('button') ?? captureThumb).addEventListener('click', () => {
  if (!captureUrl) return;
  capturePreview.showModal();
  updateScanning();
});
for (const dialog of [compare, review, capturePreview]) dialog.addEventListener('close', updateScanning);
window.addEventListener('pagehide', () => {
  scanner.stop();
  sessionOpen = false;
  unlockBarcode();
  queueBarcode();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    sessionOpen = true;
    if (source === 'camera') {
      resetReading();
      present('idle');
      announce('Tap to reopen the camera');
    }
  }
});
document.addEventListener('visibilitychange', updateScanning);
present('idle');
renderCompare();
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('./sw.js').catch(() => {});
}
