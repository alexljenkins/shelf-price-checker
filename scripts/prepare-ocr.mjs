import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const ocr = new URL('../public/ocr/', import.meta.url);
const modules = new URL('../node_modules/', import.meta.url);
const vendor = new URL('../vendor/', import.meta.url);

await mkdir(ocr, { recursive: true });

async function prepare(name, source, compress = false) {
  const file = await readFile(source);
  const bytes = compress ? gzipSync(file, { level: 9 }) : file;
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  await writeFile(new URL(name, ocr), bytes);
  return { name, hash, bytes: bytes.length };
}

const [worker, standard, fast, core, simd, relaxed] = await Promise.all([
  prepare('worker.min.js', new URL('tesseract.js/dist/worker.min.js', modules)),
  // Serve compressed bytes as files so fetch reports the bytes transferred.
  prepare('eng-standard.bin', new URL('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', modules)),
  prepare('eng-fast.bin', new URL('eng-fast.traineddata.gz', vendor)),
  ...['', '-simd', '-relaxedsimd'].map(variant => {
    const name = `tesseract-core${variant}-lstm.wasm.js`;
    return prepare(`${name}.bin`, new URL(`tesseract.js-core/${name}`, modules), true);
  }),
  prepare('LICENSE-tesseract.txt', new URL('tesseract.js/LICENSE.md', modules)),
  prepare('LICENSE-tesseract-core.txt', new URL('tesseract.js-core/LICENSE', modules)),
  prepare('LICENSE-tessdata-fast.txt', new URL('LICENSE-tessdata-fast.txt', vendor)),
]);

const manifest = { worker, models: { standard, fast }, cores: { core, simd, relaxed } };
await writeFile(new URL('manifest.json', ocr), JSON.stringify(manifest));
