import { copyFile, mkdir } from 'node:fs/promises';

const ocr = new URL('../public/ocr/', import.meta.url);
const modules = new URL('../node_modules/', import.meta.url);
const files = new Map([
  ['worker.min.js', 'tesseract.js/dist/worker.min.js'],
  ['eng.traineddata.gz', '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'],
  ['LICENSE-tesseract.txt', 'tesseract.js/LICENSE.md'],
  ['LICENSE-tesseract-core.txt', 'tesseract.js-core/LICENSE'],
]);

for (const variant of ['', '-simd', '-relaxedsimd']) {
  const filename = `tesseract-core${variant}-lstm.wasm.js`;
  files.set(filename, `tesseract.js-core/${filename}`);
}

await mkdir(ocr, { recursive: true });
await Promise.all([...files].map(([name, source]) => (
  copyFile(new URL(source, modules), new URL(name, ocr))
)));
