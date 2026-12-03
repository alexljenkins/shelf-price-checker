import { devices, expect, test } from '@playwright/test';

test('checks both labels, compares the saved products and exports an annotated photo', async ({ page, context }) => {
  const external = new Set<string>();
  page.on('request', request => {
    if (request.url().startsWith('https://') && !request.url().startsWith(new URL(page.url()).origin + '/')) {
      if (request.isNavigationRequest()) return;
      external.add(request.url());
    }
  });

  await page.goto('/');
  expect(await page.evaluate(() => isSecureContext)).toBe(true);
  await page.locator('#sample-button').click();
  await page.getByRole('button', { name: /^Standard/ }).click();
  const mismatch = page.getByRole('button', { name: /Harbour Coffee.*mismatch.*4\.00/i });
  await expect(mismatch).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /Corner Coffee.*3\.20/i })).toBeVisible();
  await expect(page.locator('#compare-count')).toHaveText('2');

  await page.locator('#shutter').click();
  await expect(page.locator('#capture-thumb')).toBeVisible();
  await page.locator('#capture-thumb').click();
  await expect(page.locator('#capture-image')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.locator('#capture-download').click();
  expect((await download).suggestedFilename()).toMatch(/\.jpg$/);
  await page.locator('#capture-close').click();

  await page.locator('#compare-button').click();
  await page.locator('#compare-query').fill('coffee');
  const rows = page.locator('#compare-list .compare-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Corner Coffee');
  await expect(rows.nth(1)).toContainText('Harbour Coffee');
  await page.locator('#compare-close').click();

  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>(resolve => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      });
    }
  });
  await page.reload();
  await page.locator('#sample-button').click();
  await expect(mismatch).toBeVisible();
  await expect(page.locator('#compare-count')).toHaveText('2');
  expect(external).toEqual(new Set());

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#compare-count')).toHaveText('2');
  await page.locator('#sample-button').click();
  await expect(mismatch).toBeVisible();
});

test('checks live camera frames and keeps the same stream playing during shutter capture', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const image = new Image();
      image.src = 'sample-shelf.png';
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const drawing = canvas.getContext('2d')!;
      drawing.drawImage(image, 0, 0);
      const started = performance.now();
      const draw = () => {
        drawing.drawImage(image, 0, 0);
        drawing.fillStyle = `rgb(${Math.floor(performance.now() - started) % 255} 0 0)`;
        drawing.fillRect(400, 400, 16, 16);
        requestAnimationFrame(draw);
      };
      draw();
      return canvas.captureStream(30);
    } });
  });

  await page.goto('/');
  await page.locator('#camera-start').click();
  await page.getByRole('button', { name: /^Standard/ }).click();
  await expect(page.getByRole('button', { name: /Harbour Coffee.*mismatch/i })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /Corner Coffee.*3\.20/i })).toBeVisible();
  const getFrameTime = () => page.locator('#camera').evaluate((video: HTMLVideoElement) => video.currentTime);
  const previous = await getFrameTime();
  await page.locator('#shutter').click();
  await expect(page.locator('#capture-thumb')).toBeVisible();
  await expect.poll(getFrameTime).toBeGreaterThan(previous);
  expect(await page.locator('#camera').evaluate((video: HTMLVideoElement) => !video.paused
    && (video.srcObject as MediaStream).getVideoTracks()[0].readyState === 'live')).toBe(true);
});

test('shows real download progress with the camera off and reuses the smaller scanner', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        document.body.dataset.cameraRequested = 'true';
        throw new DOMException('Test camera denied', 'NotAllowedError');
      };
    });
    let finishDownload!: () => void;
    const release = new Promise<void>(resolve => { finishDownload = resolve; });
    await page.route('**/ocr/eng-fast.bin?*', async route => {
      await release;
      await route.continue();
    });
    await page.goto('/');
    await page.locator('#camera-start').click();
    const dialog = page.locator('#scanner-setup');
    await expect(dialog.getByRole('button', { name: /^Standard/ })).toContainText('4.5 MB first load');
    const fast = dialog.getByRole('button', { name: /^Fast/ });
    await expect(fast).toContainText('3.6 MB first load');
    await fast.click();
    await expect(dialog.getByRole('progressbar')).toBeVisible();
    await expect.poll(async () => Number(await dialog.getByRole('progressbar').getAttribute('value'))).toBeGreaterThan(0);
    await expect(dialog.locator('#scanner-download-amount')).toContainText('of 3.6 MB');
    await expect(page.locator('#camera')).toBeHidden();
    await expect(page.locator('body')).not.toHaveAttribute('data-camera-requested');
    finishDownload();
    await expect(dialog).not.toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-camera-requested', 'true');

    let transfers = 0;
    await page.route(/\/ocr\/[^?]+\?v=/, route => {
      transfers++;
      return route.abort();
    });
    await page.reload();
    await page.locator('#camera-start').click();
    await expect(page.locator('body')).toHaveAttribute('data-camera-requested', 'true');
    expect(transfers).toBe(0);
  } finally {
    await context.close();
  }
});
