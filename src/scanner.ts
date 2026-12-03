import type { Page, Worker } from "tesseract.js";
import type { OcrBundle } from "./ocr-assets";
import { refineShelfWords, strengthenFinePrint } from "./scan-text";

export type Box = { x: number; y: number; width: number; height: number };
export type Word = { text: string; confidence: number; box: Box };
export type Reading = { words: Word[]; width: number; height: number; elapsedMs: number };

type Source = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;
type Size = { width: number; height: number };
type Snapshot = Size & { crop: Box; sharpness: number };
type Torch = { torch?: boolean | boolean[] };

const burstDuration = 200;
const sampleInterval = 45;
const focusSize = 112;

function sourceSize(source: Source): Size {
  if (source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  return { width: source.width, height: source.height };
}

// Laplacian energy measures how abruptly neighboring pixels change. Blur softens those edges.
export function frameSharpness(rgba: Uint8ClampedArray, width: number): number {
  const luminance = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < luminance.length; i += 1) {
    const offset = i * 4;
    luminance[i] = (rgba[offset] * 54 + rgba[offset + 1] * 183 + rgba[offset + 2] * 19) >> 8;
  }
  const height = luminance.length / width;
  let edgeEnergy = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const edge = 4 * luminance[i] - luminance[i - 1] - luminance[i + 1]
        - luminance[i - width] - luminance[i + width];
      edgeEnergy += edge * edge;
    }
  }
  return edgeEnergy / ((width - 2) * (height - 2));
}

function drawCrop(context: CanvasRenderingContext2D, source: Source, crop: Box): void {
  context.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, context.canvas.width, context.canvas.height);
}

function paintCapture(context: CanvasRenderingContext2D, source: Source, crop: Box, live: boolean): void {
  const maxEdge = live ? 1920 : 2200;
  const maxPixels = 2_400_000;
  const scale = Math.min(1, maxEdge / Math.max(crop.width, crop.height), Math.sqrt(maxPixels / (crop.width * crop.height)));
  const width = Math.max(1, Math.round(crop.width * scale));
  const height = Math.max(1, Math.round(crop.height * scale));
  const canvas = context.canvas;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  drawCrop(context, source, crop);
}

function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  // Keep fine strokes and spacing intact for small text.
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("The image could not be captured."));
    }, "image/png");
  });
}

function capture(context: CanvasRenderingContext2D, source: Source, crop: Box, live: boolean): Promise<Blob> {
  paintCapture(context, source, crop, live);
  return encode(context.canvas);
}

function readWords(page: Page, frame: Size, crop: Box, canvas: Size): Word[] {
  const words: Word[] = [];
  const normalizedX = (x: number) => Math.max(0, Math.min(1, (crop.x + x * crop.width / canvas.width) / frame.width));
  const normalizedY = (y: number) => Math.max(0, Math.min(1, (crop.y + y * crop.height / canvas.height) / frame.height));
  for (const block of page.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        for (const { text, confidence, bbox } of line.words) {
          const x = normalizedX(bbox.x0);
          const y = normalizedY(bbox.y0);
          const width = normalizedX(bbox.x1) - x;
          const height = normalizedY(bbox.y1) - y;
          if (!text.trim() || width <= 0 || height <= 0) continue;
          words.push({ text: text.trim(), confidence, box: { x, y, width, height } });
        }
      }
    }
  }
  return words;
}

function hasPriceText(words: Word[]): boolean {
  return words.some(({ text, confidence }) => confidence >= 45 && /\$?\d+[.,]\d{2}(?:\D|$)|\$\d+|\d+¢/.test(text));
}

function superseded(): DOMException {
  return new DOMException("The read was superseded.", "AbortError");
}

function canvasContext(options?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D {
  const context = document.createElement("canvas").getContext("2d", options);
  if (!context) throw new Error("Image capture is unavailable in this browser.");
  return context;
}

export function createScanner(video: HTMLVideoElement, callbacks: {
  onReading(reading: Reading): void;
  onStatus(status: string): void;
  onCameraEnded?(): void;
}) {
  const context = canvasContext();
  const detail = canvasContext({ willReadFrequently: true });
  const enlarged = canvasContext();
  const focus = canvasContext({ willReadFrequently: true });
  focus.canvas.width = focusSize;
  focus.canvas.height = focusSize;

  let worker: Worker | undefined;
  let work: Promise<Reading> | undefined;
  let stream: MediaStream | undefined;
  let opening: Promise<void> | undefined;
  let stopFrame: (() => void) | undefined;
  let burst: { timer: number; best: Snapshot } | undefined;
  let cameraSession = 0;
  let liveMode = 0;
  let readId = 0;
  let paused = false;
  let torchOn = false;
  let status = "";
  let recoverNext = false;

  function setStatus(value: string): void {
    if (value === status) return;
    status = value;
    callbacks.onStatus(value);
  }

  async function prepare(bundle: OcrBundle, signal: AbortSignal): Promise<void> {
    if (work) await work.catch(() => {});
    signal.throwIfAborted();
    const { createWorker, OEM, PSM } = await import("tesseract.js");
    signal.throwIfAborted();
    const script = (file: Blob) => URL.createObjectURL(new Blob([file], { type: "text/javascript" }));
    const workerUrl = script(bundle.worker);
    const coreUrl = script(bundle.core);
    const modelUrl = URL.createObjectURL(bundle.model);
    try {
      const engine = await new Promise<Worker>((resolve, reject) => {
        // The fragment satisfies Tesseract's path handling while the browser resolves the same Blob.
        createWorker("eng", OEM.LSTM_ONLY, {
          corePath: `${coreUrl}#core.js`,
          langPath: `${modelUrl}#`,
          workerPath: workerUrl,
          workerBlobURL: false,
          cacheMethod: "none",
          errorHandler: reject,
        }).then(resolve, reject);
      });
      try {
        await engine.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: "150" });
        signal.throwIfAborted();
        if (worker) await worker.terminate();
        worker = engine;
      } catch (error) {
        await engine.terminate();
        throw error;
      }
    } finally {
      for (const url of [workerUrl, coreUrl, modelUrl]) URL.revokeObjectURL(url);
    }
  }

  function recognize(
    source: Source, size: Size, crop: Box, isCurrent: () => boolean, live: boolean, recover: boolean,
    snapshot?: HTMLCanvasElement,
  ): Promise<Reading> {
    const run = async () => {
      const start = performance.now();
      const canvas = snapshot ?? context.canvas;
      const image = await (snapshot ? encode(snapshot) : capture(context, source, crop, live));
      if (!isCurrent()) throw superseded();
      const canvasSize = { width: canvas.width, height: canvas.height };
      const engine = worker;
      if (!engine) throw new Error("Set up the scanner before scanning.");
      if (!isCurrent()) throw superseded();
      const recognizeImage = async (enhance: boolean) => {
        // Tesseract's adaptive threshold handles uneven light. It costs more than the default.
        const options = enhance ? { thresholding_method: "2" } : {};
        const { data } = await engine.recognize(image, options as Parameters<Worker["recognize"]>[1], { text: false, blocks: true });
        return readWords(data, size, crop, canvasSize);
      };
      let words = await recognizeImage(live && recover);
      if (!live && !hasPriceText(words) && isCurrent()) {
        const enhanced = await recognizeImage(true);
        if (hasPriceText(enhanced) || enhanced.length > words.length) words = enhanced;
      }
      const frame = {
        x: crop.x / size.width, y: crop.y / size.height,
        width: crop.width / size.width, height: crop.height / size.height,
      };
      words = await refineShelfWords(words, frame, async (region, options) => {
        if (!isCurrent()) throw superseded();
        const x = (region.x - frame.x) * canvas.width / frame.width;
        const y = (region.y - frame.y) * canvas.height / frame.height;
        const width = region.width * canvas.width / frame.width;
        const height = region.height * canvas.height / frame.height;
        detail.canvas.width = Math.max(1, Math.ceil(width));
        detail.canvas.height = Math.max(1, Math.ceil(height));
        detail.drawImage(canvas, x, y, width, height, 0, 0, detail.canvas.width, detail.canvas.height);
        if (options.enhance) {
          const pixels = detail.getImageData(0, 0, detail.canvas.width, detail.canvas.height);
          strengthenFinePrint(pixels);
          detail.putImageData(pixels, 0, 0);
        }
        enlarged.canvas.width = detail.canvas.width * 2;
        enlarged.canvas.height = detail.canvas.height * 2;
        enlarged.drawImage(detail.canvas, 0, 0, enlarged.canvas.width, enlarged.canvas.height);
        const segmentation = { line: "7", block: "6", sparse: "11" }[options.segmentation];
        const { data } = await engine.recognize(await encode(enlarged.canvas), {
          tessedit_pageseg_mode: segmentation,
          tessedit_char_whitelist: options.characters ?? "",
          thresholding_method: "0",
        } as Parameters<Worker["recognize"]>[1], { text: false, blocks: true });
        const sourceCrop = {
          x: region.x * size.width, y: region.y * size.height,
          width: region.width * size.width, height: region.height * size.height,
        };
        return readWords(data, size, sourceCrop, enlarged.canvas);
      });
      if (!isCurrent()) throw superseded();
      return { ...size, words, elapsedMs: performance.now() - start };
    };
    const pending = run().finally(() => { work = undefined; });
    work = pending;
    return pending;
  }

  async function read(source: Source): Promise<Reading> {
    const id = ++readId;
    cancelBurst();
    try {
      if (work) await work.catch(() => {});
      if (readId !== id) throw superseded();
      const size = sourceSize(source);
      if (!size.width || !size.height) throw new Error("The image is not ready yet.");
      const crop = { x: 0, y: 0, ...size };
      return await recognize(source, size, crop, () => readId === id, false, false);
    } finally {
      if (readId === id) queueFrame();
    }
  }

  function queueFrame(delay = 0): void {
    if (stopFrame || !stream || paused || work) return;
    let frameId: number | undefined;
    const timer = window.setTimeout(() => {
      if (typeof video.requestVideoFrameCallback === "function") {
        frameId = video.requestVideoFrameCallback(sample);
      } else {
        sample();
      }
    }, delay);
    stopFrame = () => {
      window.clearTimeout(timer);
      if (frameId !== undefined) video.cancelVideoFrameCallback?.(frameId);
    };
  }

  function cancelBurst(): void {
    stopFrame?.();
    stopFrame = undefined;
    if (burst) window.clearTimeout(burst.timer);
    burst = undefined;
  }

  function sample(): void {
    stopFrame = undefined;
    if (!stream || paused || work) return;
    const size = sourceSize(video);
    if (size.width && size.height && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      // On a weak read, try a smaller high-detail area around the aim point.
      const crop = recoverNext ? {
        x: size.width * 0.16,
        y: size.height * 0.16,
        width: size.width * 0.68,
        height: size.height * 0.68,
      } : { x: 0, y: 0, ...size };
      drawCrop(focus, video, crop);
      const rgba = focus.getImageData(0, 0, focusSize, focusSize).data;
      const sharpness = frameSharpness(rgba, focusSize);
      if (!burst || sharpness > burst.best.sharpness) {
        const best = { ...size, crop, sharpness };
        paintCapture(context, video, crop, true);
        if (burst) burst.best = best;
        else burst = { timer: window.setTimeout(finishBurst, burstDuration), best };
      }
    }
    queueFrame(sampleInterval);
  }

  function finishBurst(): void {
    const snapshot = burst?.best;
    cancelBurst();
    if (!snapshot || !stream || paused || work) return;
    const mode = liveMode;
    const id = readId;
    const isCurrent = () => liveMode === mode && readId === id;
    let delay = 0;
    setStatus("Reading labels…");
    const { width, height, crop } = snapshot;
    void recognize(video, { width, height }, crop, isCurrent, true, recoverNext, context.canvas)
      .then((reading) => {
        if (!isCurrent()) return;
        const foundPrice = hasPriceText(reading.words);
        const enoughText = foundPrice && reading.words.filter(({ confidence }) => confidence >= 45).length >= 5;
        recoverNext = !enoughText && !recoverNext;
        delay = Math.min(250, reading.elapsedMs * 0.2);
        setStatus(foundPrice ? "Point at the shelf labels." : "Move closer to the labels.");
        callbacks.onReading(reading);
      })
      .catch((error: unknown) => {
        if (!isCurrent() || (error instanceof DOMException && error.name === "AbortError")) return;
        delay = 3_000;
        setStatus("Text recognition is unavailable. Enter the price by hand.");
      })
      .finally(() => {
        queueFrame(delay);
      });
  }

  function pause(): void {
    paused = true;
    liveMode += 1;
    cancelBurst();
  }

  function resume(): void {
    if (paused) recoverNext = false;
    paused = false;
    queueFrame();
  }

  function stop(): void {
    cameraSession += 1;
    readId += 1;
    pause();
    opening = undefined;
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    video.srcObject = null;
    torchOn = false;
    status = "";
  }

  function start(): Promise<void> {
    if (opening) return opening;
    if (stream) return Promise.resolve();
    const session = ++cameraSession;
    paused = false;
    setStatus("Opening camera…");
    opening = (async () => {
      if (!window.isSecureContext) {
        throw new DOMException("Open this page over HTTPS to use the camera.", "SecurityError");
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new DOMException("This browser cannot open the camera.", "NotSupportedError");
      }
      const camera = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 24, max: 30 },
        },
      });
      if (cameraSession !== session) {
        camera.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = camera;
      video.muted = true;
      video.playsInline = true;
      video.srcObject = camera;
      for (const track of camera.getVideoTracks()) {
        track.addEventListener("ended", () => {
          if (stream !== camera) return;
          stop();
          setStatus("The camera stopped. Open it again to scan.");
          callbacks.onCameraEnded?.();
        }, { once: true });
      }
      await video.play();
      if (cameraSession !== session) return;
      recoverNext = false;
      setStatus("Point at the shelf labels.");
      queueFrame();
    })().catch((error: unknown) => {
      if (cameraSession !== session) return;
      stop();
      throw error;
    }).finally(() => {
      if (cameraSession === session) opening = undefined;
    });
    return opening;
  }

  function supportsTorch(): boolean {
    const track = stream?.getVideoTracks()[0];
    const torch = (track?.getCapabilities?.() as Torch | undefined)?.torch;
    return torch === true || (Array.isArray(torch) && torch.includes(true));
  }

  async function toggleTorch(): Promise<boolean> {
    const camera = stream;
    const track = camera?.getVideoTracks()[0];
    if (!track || !supportsTorch()) return false;
    const constraint = { torch: !torchOn } as MediaTrackConstraintSet & { torch: boolean };
    await track.applyConstraints({ advanced: [constraint] });
    if (stream !== camera) return false;
    torchOn = (track.getSettings() as MediaTrackSettings & { torch?: boolean }).torch ?? constraint.torch;
    return torchOn;
  }

  return { start, stop, pause, resume, read, prepare, supportsTorch, toggleTorch };
}
