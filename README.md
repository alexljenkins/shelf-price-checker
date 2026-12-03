# Shelf Price Checker

Check Australian supermarket unit prices with your phone. The browser reads shelf tags, calculates price per unit and keeps the shopping trip on the phone.

Open the page in Android Chrome and allow the camera. Hold the phone steady near one or more tags. Tap a tag to check its details or scan the pack. A red outline marks a difference between a readable tag's displayed and calculated unit price. Tap the shutter to capture a photo with the results below it. Tap Compare to search the trip and sort prices against the same unit.

On the first scan, choose **Standard** for small print or **Fast** for a smaller download. The setup screen shows bytes received and percent complete before opening the camera. The browser keeps completed files and reuses them on later visits. You can change the choice under **Scanner model**.

An amber outline marks a price that needs confirmation. Tap it to check the numbers before saving it to Compare. Saved photos include amber outlines so you can see which tags need a check.

The app checks the label's arithmetic. Where the tag and pack disagree, confirm that they describe the same product. The camera cannot check the checkout price or weigh a pack.

## Run locally

Use Node.js 22.12 or newer and pnpm. The build copies the text recognition files from its dependencies. The phone needs HTTPS to use its camera. Try the included sample or open a photo without camera access.

```sh
pnpm install
pnpm dev
```

Build the static site and run the checks. The browser checks use installed Google Chrome.

```sh
pnpm build
pnpm test
pnpm test:browser
```

Serve the contents of `dist/` over HTTPS. The browser caches the page and the text recognition files it requests. After a successful scan and caching, it can scan offline. Use the same browser to keep the local trip. Use **Clear trip** to remove its items.

## Licenses

The app uses the MIT license. The build includes license files for Tesseract.js, Tesseract.js Core and the [Tesseract Fast English model, version 4.1.0](https://github.com/tesseract-ocr/tessdata_fast/tree/4.1.0). Browser frames and scan results stay on the device.
