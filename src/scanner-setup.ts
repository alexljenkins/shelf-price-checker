import { getOcrAssets } from './ocr-assets';
import type { Model, OcrBundle } from './ocr-assets';

const storageKey = 'shelf-price-checker:model';
const size = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

function savedModel(): Model | undefined {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored === 'standard' || stored === 'fast') return stored;
  } catch {}
}

export function createScannerSetup(dialog: HTMLDialogElement, prepare: (files: OcrBundle, signal: AbortSignal) => Promise<void>) {
  const title = dialog.querySelector<HTMLElement>('h2')!;
  const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
  const choices = dialog.querySelector<HTMLFormElement>('form')!;
  const transfer = dialog.querySelector<HTMLElement>('#scanner-transfer')!;
  const progress = dialog.querySelector<HTMLProgressElement>('progress')!;
  const amount = dialog.querySelector<HTMLElement>('#scanner-download-amount')!;
  const percent = dialog.querySelector<HTMLElement>('#scanner-download-percent')!;
  const cancel = dialog.querySelector<HTMLButtonElement>('#scanner-setup-close')!;

  let selected = savedModel();
  let ready: Model | undefined;
  let run: AbortController | undefined;

  const stop = () => run?.abort();
  cancel.addEventListener('click', stop);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    stop();
  });

  function pick(signal: AbortSignal): Promise<Model> {
    choices.hidden = false;
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      choices.addEventListener('submit', event => {
        event.preventDefault();
        const submitter = (event as SubmitEvent).submitter as HTMLButtonElement;
        resolve(submitter.value === 'fast' ? 'fast' : 'standard');
      }, { once: true, signal });
    });
  }

  return async function setup(changeModel = false): Promise<boolean> {
    if (!changeModel && ready === selected && ready) return true;
    if (run) return false;
    const operation = new AbortController();
    const { signal } = operation;
    run = operation;
    choices.hidden = true;
    transfer.hidden = true;
    title.textContent = 'Set up the scanner';
    status.textContent = 'Checking scanner files…';
    dialog.showModal();

    try {
      const assets = await getOcrAssets(signal);
      for (const model of ['standard', 'fast'] as const) {
        const details = choices.querySelector<HTMLElement>(`[value="${model}"] small`)!;
        details.textContent = `${size(assets.firstLoadSize(model))} first load · ${size(assets.modelSize(model))} model`;
      }

      let choice = changeModel ? undefined : selected;
      let message = 'Choose how the scanner reads labels.';
      while (!signal.aborted) {
        title.textContent = 'Choose a scanner model';
        status.textContent = message;
        const model = choice ?? await pick(signal);
        choice = undefined;
        choices.hidden = true;
        if (ready !== model) {
          const attempt = new AbortController();
          signal.addEventListener('abort', () => attempt.abort(), { once: true });
          try {
            const files = await assets.download(model, attempt.signal, ({ received, total }) => {
              if (attempt.signal.aborted) return;
              if (total === 0) {
                title.textContent = 'Starting cached scanner';
                status.textContent = 'The download is already on this device.';
                return;
              }
              if (transfer.hidden) {
                title.textContent = 'Downloading scanner';
                status.textContent = 'The scanner will start when the files are ready.';
                transfer.hidden = false;
              }
              const value = Math.min(100, Math.floor(received * 100 / total));
              progress.value = value;
              amount.textContent = `${size(received)} of ${size(total)}`;
              percent.textContent = `${value}%`;
            });
            title.textContent = 'Starting scanner';
            status.textContent = 'Getting text recognition ready…';
            await prepare(files, signal);
            ready = model;
          } catch {
            if (signal.aborted) return false;
            transfer.hidden = true;
            message = 'Scanner setup failed. Check your connection and retry, or choose another model.';
            continue;
          } finally {
            attempt.abort();
          }
        }
        selected = model;
        try { localStorage.setItem(storageKey, model); } catch {}
        return true;
      }
      return false;
    } catch {
      if (!signal.aborted) {
        title.textContent = 'Scanner unavailable';
        status.textContent = 'Could not check the scanner files. Check your connection and try again.';
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      }
      return false;
    } finally {
      operation.abort();
      dialog.close();
      run = undefined;
    }
  };
}
