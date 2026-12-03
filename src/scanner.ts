import type { Page, Worker } from "tesseract.js";
import type { OcrBundle } from "./ocr-assets";

export type Box = { x: number; y: number; width: number; height: number };
export type Word = { text: string; confidence: number; box: Box };
export type Reading = { words: Word[]; width: number; height: number; elapsedMs: number };

type Source = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;
type Size = { width: number; height: number };
type Frame = Size & { crop: Box; pixels: Uint8Array };
type Torch = { torch?: boolean | boolean[] };

const motionInterval = 125;
const signatureWidth = 40;
const signatureHeight = 28;
// Samples along each cell edge. One sample per cell skips pixels, so fine print flickers when the view shifts slightly.
const cellSamples = 8;

function sourceSize(source: Source): Size {
  if (source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  return { width: source.width, height: source.height };
}

function visibleCrop(video: HTMLVideoElement, { width, height }: Size): Box {
  const viewWidth = video.clientWidth;
  const viewHeight = video.clientHeight;
  if (!viewWidth || !viewHeight) return { x: 0, y: 0, width, height };
  // Match the centered object-fit: cover preview.
  const scale = Math.max(viewWidth / width, viewHeight / height);
  const cropWidth = viewWidth / scale;
  const cropHeight = viewHeight / scale;
  return { x: (width - cropWidth) / 2, y: (height - cropHeight) / 2, width: cropWidth, height: cropHeight };
}

function resized(before: Frame, after: Frame): boolean {
  return before.width !== after.width || before.height !== after.height
    || Math.abs(before.crop.width - after.crop.width) > 2 || Math.abs(before.crop.height - after.crop.height) > 2;
}

function viewChanged(before: Frame, after: Frame): boolean {
  if (resized(before, after)) return true;

  // Check quadrants as well as the whole image. A nearby tag can move in just one corner.
  const quadrantDifference = [0, 0, 0, 0];
  let difference = 0;
  for (let i = 0; i < after.pixels.length; i += 1) {
    const delta = Math.abs(before.pixels[i] - after.pixels[i]);
    difference += delta;
    const quadrant = Number(i >= after.pixels.length / 2) * 2 + Number(i % signatureWidth >= signatureWidth / 2);
    quadrantDifference[quadrant] += delta;
  }
  return difference / after.pixels.length > 6
    || quadrantDifference.some((sum) => sum / (after.pixels.length / 4) > 14);
}

// A hand-held view slides while a read runs. The read stays valid within 2 signature cells, about 5% of the view.
export function viewMoved(before: Frame, after: Frame): boolean {
  if (resized(before, after)) return true;
  // Mean difference where the two overlap, with `other` slid by whole cells.
  const difference = (other: Frame, slideX: number, slideY: number) => {
    let sum = 0;
    let count = 0;
    for (let y = Math.max(0, slideY); y < signatureHeight + Math.min(0, slideY); y += 1) {
      for (let x = Math.max(0, slideX); x < signatureWidth + Math.min(0, slideX); x += 1) {
        sum += Math.abs(before.pixels[y * signatureWidth + x] - other.pixels[(y - slideY) * signatureWidth + x - slideX]);
        count += 1;
      }
    }
    return sum / count;
  };
  // A slide that ends between cells can differ by half the contrast of neighbouring cells.
  const limit = Math.max(6, (difference(before, 1, 0) + difference(before, 0, 1)) / 2);
  for (let slideY = -2; slideY <= 2; slideY += 1) {
    for (let slideX = -2; slideX <= 2; slideX += 1) {
      if (difference(after, slideX, slideY) <= limit) return false;
    }
  }
  return true;
}

function drawCrop(context: CanvasRenderingContext2D, source: Source, crop: Box): void {
  context.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, context.canvas.width, context.canvas.height);
}

function capture(context: CanvasRenderingContext2D, source: Source, crop: Box, live: boolean): Promise<Blob> {
  const maxEdge = live ? 1600 : 2200;
  const maxPixels = live ? 1_150_000 : 2_000_000;
  const scale = Math.min(1, maxEdge / Math.max(crop.width, crop.height), Math.sqrt(maxPixels / (crop.width * crop.height)));
  const width = Math.max(1, Math.round(crop.width * scale));
  const height = Math.max(1, Math.round(crop.height * scale));
  const canvas = context.canvas;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  drawCrop(context, source, crop);
  // Keep fine strokes and spacing intact for small text.
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("The image could not be captured."));
    }, "image/png");
  });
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
  const motion = canvasContext({ willReadFrequently: true });
  motion.canvas.width = signatureWidth * cellSamples;
  motion.canvas.height = signatureHeight * cellSamples;

  let worker: Worker | undefined;
  let work: Promise<Reading> | undefined;
  let stream: MediaStream | undefined;
  let opening: Promise<void> | undefined;
  let stopFrame: (() => void) | undefined;
  let cameraSession = 0;
  let readId = 0;
  let paused = false;
  let torchOn = false;
  let status = "";
  let previousFrame: Frame | undefined;
  let activeFrame: Frame | undefined;
  let sampledFrame: Frame | undefined;
  let displayedFrame: Frame | undefined;
  let nextScan = 0;
  let weakReads = 0;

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

  function frameSignature(): Frame | undefined {
    const size = sourceSize(video);
    if (!size.width || !size.height || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    const crop = visibleCrop(video, size);
    drawCrop(motion, video, crop);
    const { width, height } = motion.canvas;
    const rgba = motion.getImageData(0, 0, width, height).data;
    const sums = new Uint32Array(signatureWidth * signatureHeight);
    for (let i = 0; i < width * height; i += 1) {
      const cell = Math.floor(i / width / cellSamples) * signatureWidth + Math.floor(i % width / cellSamples);
      sums[cell] += rgba[i * 4] * 54 + rgba[i * 4 + 1] * 183 + rgba[i * 4 + 2] * 19;
    }
    const pixels = Uint8Array.from(sums, (sum) => sum / (256 * cellSamples * cellSamples));
    return { ...size, crop, pixels };
  }

  function recognize(
    source: Source, size: Size, crop: Box, isCurrent: () => boolean, live: boolean, recover: boolean,
  ): Promise<Reading> {
    const run = async () => {
      const start = performance.now();
      const image = await capture(context, source, crop, live);
      if (!isCurrent()) throw superseded();
      const canvasSize = { width: context.canvas.width, height: context.canvas.height };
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
      if (!isCurrent()) throw superseded();
      return { ...size, words, elapsedMs: performance.now() - start };
    };
    const pending = run().finally(() => { work = undefined; });
    work = pending;
    return pending;
  }

  async function read(source: Source): Promise<Reading> {
    const id = ++readId;
    if (work) await work.catch(() => {});
    if (readId !== id) throw superseded();
    const size = sourceSize(source);
    if (!size.width || !size.height) throw new Error("The image is not ready yet.");
    const crop = source instanceof HTMLVideoElement
      ? visibleCrop(source, size)
      : { x: 0, y: 0, ...size };
    return recognize(source, size, crop, () => readId === id, false, false);
  }

  function queueFrame(): void {
    if (stopFrame || !stream || paused) return;
    let frameId: number | undefined;
    const timer = window.setTimeout(() => {
      if (typeof video.requestVideoFrameCallback === "function") {
        frameId = video.requestVideoFrameCallback(sample);
      } else {
        sample();
      }
    }, motionInterval);
    stopFrame = () => {
      window.clearTimeout(timer);
      if (frameId !== undefined) video.cancelVideoFrameCallback?.(frameId);
    };
  }

  function sample(): void {
    stopFrame = undefined;
    if (!stream || paused) return;
    queueFrame();
    const frame = frameSignature();
    if (!frame) return;
    const still = previousFrame && !viewChanged(previousFrame, frame);
    previousFrame = frame;
    if (activeFrame && viewMoved(activeFrame, frame)) {
      activeFrame = undefined;
    }
    if (sampledFrame && viewMoved(sampledFrame, frame)) {
      sampledFrame = undefined;
      weakReads = 0;
      nextScan = 0;
    }
    if (displayedFrame && viewMoved(displayedFrame, frame)) {
      displayedFrame = undefined;
      callbacks.onReading({ words: [], width: frame.width, height: frame.height, elapsedMs: 0 });
    }
    if (!still || work || performance.now() < nextScan || !stream || paused) return;
    // Read a still scene only once unless the first read needs help.
    if (sampledFrame && (weakReads === 0 || weakReads >= 3)) return;

    activeFrame = frame;
    const id = readId;
    const isCurrent = () => activeFrame === frame && readId === id;
    const recover = weakReads % 2 === 1;
    // On a weak read, try a smaller high-detail area around the aim point.
    const inset = recover ? 0.16 : 0;
    const crop = {
      x: frame.crop.x + frame.crop.width * inset,
      y: frame.crop.y + frame.crop.height * inset,
      width: frame.crop.width * (1 - 2 * inset),
      height: frame.crop.height * (1 - 2 * inset),
    };
    void recognize(video, { width: frame.width, height: frame.height }, crop, isCurrent, true, recover)
      .then((reading) => {
        const current = frameSignature();
        if (!isCurrent() || !current || viewMoved(frame, current)) return;
        const foundPrice = hasPriceText(reading.words);
        const enoughText = foundPrice && reading.words.filter(({ confidence }) => confidence >= 45).length >= 5;
        sampledFrame = frame;
        weakReads = enoughText ? 0 : weakReads + 1;
        nextScan = performance.now() + Math.max(200, Math.min(1_200, reading.elapsedMs * 0.6));
        displayedFrame = reading.words.length ? frame : undefined;
        setStatus(foundPrice ? "Point at the shelf labels." : "Hold steady or move closer.");
        callbacks.onReading(reading);
      })
      .catch((error: unknown) => {
        if (!isCurrent() || (error instanceof DOMException && error.name === "AbortError")) return;
        nextScan = performance.now() + 3_000;
        setStatus("Text recognition is unavailable. Enter the price by hand.");
      })
      .finally(() => {
        if (activeFrame === frame) activeFrame = undefined;
      });
  }

  function pause(): void {
    paused = true;
    stopFrame?.();
    stopFrame = undefined;
    previousFrame = undefined;
    activeFrame = undefined;
  }

  function resume(): void {
    if (paused) {
      sampledFrame = undefined;
      nextScan = 0;
      weakReads = 0;
    }
    paused = false;
    queueFrame();
  }

  function stop(): void {
    cameraSession += 1;
    readId += 1;
    pause();
    sampledFrame = undefined;
    displayedFrame = undefined;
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
          const { width, height } = sourceSize(video);
          const hadReading = displayedFrame !== undefined;
          stop();
          if (hadReading) callbacks.onReading({ words: [], width, height, elapsedMs: 0 });
          setStatus("The camera stopped. Open it again to scan.");
          callbacks.onCameraEnded?.();
        }, { once: true });
      }
      await video.play();
      if (cameraSession !== session) return;
      nextScan = 0;
      weakReads = 0;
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
