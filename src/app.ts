import { capturePhoto, snapshotFrame } from './capture';
import { createTrip } from './compare';
import { annotationsFor, displayScanResults } from './overlay';
import { manualTag, renderReview } from './review';
import { createScanner } from './scanner';
import { createScannerSetup } from './scanner-setup';
import { findPackQuantity, parseTags, preferredOffer } from './tags';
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

let source: 'idle' | 'camera' | 'photo' = 'idle';
let tags: Tag[] = [];
let changing = 0;
let captureUrl: string | undefined;
let photoUrl: string | undefined;
let packTag: Tag | undefined;
let takingPhoto = false;
let sessionOpen = true;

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
    if (source === 'camera' && !packTag && sessionOpen) applyReading(reading);
  },
  onStatus: message => {
    if ((source === 'camera' || source === 'photo') && !packTag) announce(message);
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
  resultsEmpty.hidden = tags.length > 0;
  resultsEmpty.textContent = source === 'photo' ? 'Results from this photo appear here.' : 'Aim at the shelf label.';
  displayScanResults(resultList, tags, index => openReview(tags[index]));
}

const tagCount = (read: Tag[]) => read.length === 1 ? '1 tag read' : `${read.length} tags read`;

function applyReading(reading: Reading) {
  const read = parseTags(reading.words).map(trip.confirmed);
  if (read.length || source === 'photo') {
    tags = read;
    renderResults();
  }
  recordTags(read);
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
  results.hidden = next === 'idle';
  renderResults();
  resume.hidden = next !== 'photo';
  cameraStart.hidden = next !== 'idle';
  shutter.disabled = next === 'idle';
  torch.disabled = next !== 'camera' || !scanner.supportsTorch();
  torch.hidden = torch.disabled;
  if (torch.disabled) torch.setAttribute('aria-pressed', 'false');
}

function resetReading() {
  packTag = undefined;
  tags = [];
  renderResults();
}

function updateScanning() {
  if (source !== 'camera') return;
  if (packTag || review.open || compare.open || capturePreview.open || document.hidden) scanner.pause();
  else scanner.resume();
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
      shutter.disabled = false;
      applyReading(reading);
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
  const operation = changing;
  try {
    const frame = snapshotFrame(source === 'camera' ? camera : photo);
    let capturedTags = source === 'photo' ? tags : [];
    if (source === 'camera') {
      announce('Photo taken. Checking tags');
      try {
        const reading = await scanner.read(frame);
        capturedTags = operation === changing ? applyReading(reading) : parseTags(reading.words).map(trip.confirmed);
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
    if (operation === changing) announce(capturedTags.length ? `Photo captured. ${tagCount(capturedTags)}` : 'Photo captured. No price tag read.');
  } catch {
    if (operation === changing) announce('Could not capture this frame. Try again.');
  } finally {
    takingPhoto = false;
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
