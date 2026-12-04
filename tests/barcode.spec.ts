import { expect, test } from '@playwright/test';
import { writeBarcode } from 'zxing-wasm/writer';

test('locks a live barcode, accepts one shelf tag on the shutter, and saves the paired product', async ({ page }) => {
  const code = '3017620422003';
  const { image } = await writeBarcode(code, { format: 'EAN13', scale: 4 });
  const barcodeUrl = `data:image/png;base64,${Buffer.from(await image!.arrayBuffer()).toString('base64')}`;
  let lookups = 0;
  await page.route(`https://world.openfoodfacts.org/api/v2/product/${code}.json?*`, route => {
    if (route.request().method() === 'GET') lookups++;
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'x-user-agent' },
      json: { status: 1, product: { product_name: 'Dark roast', brands: 'Catalog Coffee', quantity: '250 g' } },
    });
  });
  await page.addInitScript(barcodeUrl => {
    Object.defineProperty(window, 'BarcodeDetector', { value: undefined });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      const images = await Promise.all([barcodeUrl, 'sample-shelf.png'].map(async url => {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
      }));
      const [barcode, shelf] = images;
      const canvas = document.createElement('canvas');
      canvas.width = 960;
      canvas.height = 1200;
      const drawing = canvas.getContext('2d')!;
      const draw = () => {
        drawing.fillStyle = '#fff';
        drawing.fillRect(0, 0, 960, 1200);
        const frame = document.body.dataset.testFrame;
        if (frame === 'two-tags') drawing.drawImage(shelf, 0, 0);
        else if (frame === 'one-tag') {
          drawing.fillStyle = '#000';
          drawing.font = 'bold 56px sans-serif';
          drawing.fillText('Dark Roast 250 g', 110, 540);
          drawing.fillText('$10.00', 110, 620);
          drawing.fillText('$4.00 / 100 g', 110, 700);
        } else drawing.drawImage(barcode, (960 - barcode.width) / 2, 530);
        requestAnimationFrame(draw);
      };
      draw();
      return canvas.captureStream(30);
    } });
  }, barcodeUrl);

  await page.goto('/');
  await page.locator('#camera-start').click();
  await page.getByRole('button', { name: /^Standard/ }).click();
  const lock = page.locator('#barcode-lock');
  await expect(lock).toContainText('Catalog Coffee Dark roast · 250 g');
  await page.getByRole('button', { name: 'Unlock barcode' }).click();
  await expect(lock).toBeHidden();
  expect(lookups).toBe(1);

  const show = (frame: string) => page.evaluate(async value => {
    document.body.dataset.testFrame = value;
    const video = document.querySelector<HTMLVideoElement>('#camera')!;
    await new Promise<void>(resolve => video.requestVideoFrameCallback(() => video.requestVideoFrameCallback(() => resolve())));
  }, frame);
  await show('two-tags');
  await expect(page.getByRole('button', { name: /Harbour Coffee/ })).toBeVisible();
  await page.waitForTimeout(650);
  await show('barcode');
  await expect(lock).toBeVisible();
  await expect(lock).toContainText('Catalog Coffee Dark roast');
  expect(lookups).toBe(1);

  await show('two-tags');
  await page.locator('#shutter').click();
  await expect(page.locator('#scanner-status')).toContainText('Barcode locked. Take a photo with one price tag.');
  await expect(lock).toBeVisible();

  await show('one-tag');
  await page.locator('#shutter').click();
  await expect(lock).toBeHidden();
  await page.locator('#compare-button').click();
  await expect(page.locator('#compare-list')).toContainText('Catalog Coffee Dark roast');
  expect(await page.evaluate(() => localStorage.getItem('shelf-price-checker:trip'))).toContain(code);
});
