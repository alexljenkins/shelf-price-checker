import { parseQuantity } from './tags-values';
import type { Quantity } from './tags';

type ImageSource = HTMLVideoElement | HTMLImageElement;
type NativeDetector = { detect(source: ImageSource): Promise<{ rawValue: string }[]> };
type DetectorClass = {
  new(options: { formats: string[] }): NativeDetector;
  getSupportedFormats(): Promise<string[]>;
};
type Product = { name?: string; quantity?: Quantity };

function gtin(value: string): boolean {
  if (!/^(?:\d{8}|\d{12,14})$/.test(value)) return false;
  return Array.from(value).reverse().reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10 === 0;
}

export function createBarcodeReader() {
  let native: Promise<NativeDetector | undefined> | undefined;
  let worker: Worker | undefined;

  async function detectNative() {
    const Detector = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
    if (!Detector) return;
    const supported = await Detector.getSupportedFormats();
    const formats = ['ean_13', 'ean_8', 'upc_a', 'itf'].filter(format => supported.includes(format));
    if (formats.includes('ean_13') && formats.includes('ean_8')) return new Detector({ formats });
  }

  async function detectFallback(source: ImageSource): Promise<string[]> {
    const [width, height] = source instanceof HTMLVideoElement
      ? [source.videoWidth, source.videoHeight] : [source.naturalWidth, source.naturalHeight];
    const scale = Math.min(1, 1280 / Math.max(width, height));
    const bitmap = await createImageBitmap(source, {
      resizeWidth: Math.max(1, Math.round(width * scale)), resizeHeight: Math.max(1, Math.round(height * scale)),
    });
    try {
      const reader = worker ??= new Worker(new URL('./barcode-worker.ts', import.meta.url), { type: 'module' });
      return await new Promise<string[]>((resolve, reject) => {
        const { port1, port2 } = new MessageChannel();
        const failed = () => finish();
        const timer = window.setTimeout(failed, 4_000);
        function finish(values?: string[]) {
          window.clearTimeout(timer);
          reader.removeEventListener('error', failed);
          port1.close();
          if (values) resolve(values);
          else {
            if (worker === reader) worker = undefined;
            reader.terminate();
            reject(new Error('Barcode reader unavailable.'));
          }
        }
        reader.addEventListener('error', failed, { once: true });
        port1.onmessage = ({ data }) => finish(data);
        try { reader.postMessage(bitmap, [bitmap, port2]); }
        catch { port2.close(); failed(); }
      });
    } finally {
      bitmap.close();
    }
  }

  return async (source: ImageSource): Promise<string[]> => {
    const detector = await (native ??= detectNative().catch(() => undefined));
    if (detector) {
      try {
        return [...new Set((await detector.detect(source)).map(({ rawValue }) => rawValue).filter(gtin))];
      } catch {
        native = Promise.resolve(undefined);
      }
    }
    return [...new Set((await detectFallback(source)).filter(gtin))];
  };
}

export function createProductLookup() {
  const cache = new Map<string, Product | null>();
  let reads: number[] = [];

  return async (code: string, signal: AbortSignal): Promise<Product | null> => {
    if (cache.has(code)) return cache.get(code)!;
    const now = Date.now();
    reads = reads.filter(time => now - time < 60_000);
    if (reads.length >= 15) throw new Error('Product lookup limit reached.');
    reads.push(now);
    const url = new URL(`/api/v2/product/${code}.json`, 'https://world.openfoodfacts.org');
    url.searchParams.set('fields', 'product_name,brands,quantity');
    const response = await fetch(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(2_500)]),
      headers: { 'X-User-Agent': 'ShelfPriceChecker/0.1 (https://github.com/alexljenkins/shelf-price-checker)' },
    });
    if (!response.ok && response.status !== 404) throw new Error('Product lookup unavailable.');
    const { status, product } = await response.json() as { status: number; product?: Record<string, unknown> };
    const field = (key: string) => typeof product?.[key] === 'string' ? product[key].trim() : '';
    const brand = field('brands').split(',')[0].trim();
    const title = field('product_name');
    const name = brand && !title.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${title}`.trim() : title;
    const size = field('quantity');
    const quantity = parseQuantity(size.replace(/\s+[e℮]$/i, ''));
    const match = status === 1 && (name || quantity) ? { name: name || undefined, quantity } : null;
    cache.set(code, match);
    return match;
  };
}
