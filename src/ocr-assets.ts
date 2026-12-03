import { relaxedSimd, simd } from 'wasm-feature-detect';

export type Model = 'standard' | 'fast';
type Asset = { name: string; hash: string; bytes: number };
type Manifest = {
  worker: Asset;
  models: Record<Model, Asset>;
  cores: { core: Asset; simd: Asset; relaxed: Asset };
};
export type OcrBundle = { worker: Blob; core: Blob; model: Blob };
export type DownloadProgress = { received: number; total: number };

const base = new URL(`${import.meta.env.BASE_URL}ocr/`, document.baseURI);
const urlFor = ({ name, hash }: Asset) => new URL(`${name}?v=${hash}`, base);
const cacheName = 'shelf-ocr-assets-v1';

export async function getOcrAssets(signal: AbortSignal) {
  const response = await fetch(new URL('manifest.json', base), { signal });
  if (!response.ok) throw new Error('Scanner files are unavailable.');
  const manifest = await response.json() as Manifest;
  const core = await relaxedSimd() ? manifest.cores.relaxed : await simd() ? manifest.cores.simd : manifest.cores.core;
  const cache = await globalThis.caches?.open(cacheName).catch(() => undefined);
  const files = (model: Model) => [manifest.worker, core, manifest.models[model]];

  return {
    firstLoadSize: (model: Model) => files(model).reduce((total, asset) => total + asset.bytes, 0),
    modelSize: (model: Model) => manifest.models[model].bytes,
    async download(model: Model, signal: AbortSignal, report: (progress: DownloadProgress) => void): Promise<OcrBundle> {
      const assets = files(model);
      const available = await Promise.all(assets.map(async asset => {
        const response = await cache?.match(urlFor(asset)).catch(() => undefined);
        return response?.blob().catch(() => undefined);
      }));
      const missing = available.map((blob, index) => blob?.size === assets[index].bytes ? 0 : assets[index].bytes);
      const total = missing.reduce((sum, size) => sum + size, 0);
      let received = 0;
      report({ received, total });

      const [worker, coreFile, modelFile] = await Promise.all(assets.map(async (asset, index) => {
        signal.throwIfAborted();
        if (!missing[index]) return available[index]!;
        const url = urlFor(asset);
        const response = await fetch(url, { signal });
        if (!response.ok || !response.body) throw new Error(`Could not download ${asset.name}.`);
        let bytes = 0;
        const count = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            bytes += chunk.byteLength;
            received += chunk.byteLength;
            report({ received, total });
            controller.enqueue(chunk);
          },
        });
        const blob = await new Response(response.body.pipeThrough(count)).blob();
        if (bytes !== asset.bytes) throw new Error(`Incomplete download of ${asset.name}.`);
        await cache?.put(url, new Response(blob)).catch(() => {});
        return blob;
      }));

      const script = await new Response(coreFile.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
      signal.throwIfAborted();
      return { worker, core: script, model: modelFile };
    },
  };
}
