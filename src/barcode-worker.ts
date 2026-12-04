import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

prepareZXingModule({ overrides: { locateFile: () => new URL(wasmUrl, self.location.href).href } });

self.onmessage = async ({ data: bitmap, ports: [reply] }: MessageEvent<ImageBitmap>) => {
  try {
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const results = await readBarcodes(image, { formats: ['EAN13', 'EAN8', 'UPCA', 'ITF14'], maxNumberOfSymbols: 4 });
    reply.postMessage(results.filter(result => result.isValid).map(result => result.text));
  } catch {
    reply.postMessage(null);
  } finally {
    bitmap.close();
    reply.close();
  }
};
