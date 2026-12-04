# Shelf Price Checker

Check Australian supermarket unit prices with your phone. The browser reads shelf tags, calculates price per unit and keeps the shopping trip on the phone.

Open the page in Android Chrome and allow the camera. Aim at one or more shelf tags. The camera picks a frame from a short burst and reads it while the preview keeps playing. The last result stays below the viewfinder. Tap a result to check its details or scan the pack. Tap the shutter to save a photo with its results. Tap Compare to find and sort scanned items by unit price.

To pair a packaged food with its price, aim at one barcode. When the product locks below the viewfinder, aim at one shelf tag and tap the shutter. The lock stays if the photo has several tags or no usable price. Tap × to clear it. If the lookup fails or the product is missing, the app can still pair the barcode with the photo.

The browser reads the barcode on the device. It sends the number to [Open Food Facts](https://world.openfoodfacts.org/) to look up the product name and pack size. The free catalogue has gaps and needs internet access. Camera frames and price photos stay on the device. The app uses the browser's barcode reader where available and loads [ZXing WASM](https://github.com/Sec-ant/zxing-wasm) only as a fallback.

On the first scan, choose **Standard** for small print or **Fast** for a smaller download. The setup screen shows bytes received and percent complete before opening the camera. The browser keeps completed files and reuses them on later visits. You can change the choice under **Scanner model**.

Each result shows the shelf price, pack size, printed unit price and calculated unit price. Amber means the app needs you to check the details. Saved photos mark the corresponding shelf tags and keep the original numbers readable.

## Text recognition options

| Option | First download | What to test |
| --- | --- | --- |
| Tesseract Fast and Standard | About 3.6 MB and 4.5 MB, including the runtime | Both are available now. |
| [PaddleOCR v6 Tiny](https://github.com/PaddlePaddle/PaddleOCR/blob/main/docs/version3.x/algorithm/PP-OCRv6/PP-OCRv6.en.md) | About 6 MB for the [detector](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx/tree/main) and [recogniser](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/tree/main), plus a browser runtime | The smallest alternative to test on shelf images, especially faint print. |
| PaddleOCR v5 Mobile English | About 16 MB including the browser runtime, measured with gzip | The [detector](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx) and [English recogniser](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx) are separate models. |
| [Tesseract Best](https://github.com/tesseract-ocr/tessdata_best/blob/main/eng.traineddata) | 14.7 MB of uncompressed model data, plus the runtime | It uses the same engine as Fast and Standard. |

[Google ML Kit](https://developers.google.com/ml-kit/vision/text-recognition/v2/android) needs an Android app. Chrome's experimental [TextDetector](https://chromestatus.com/feature/5644087665360896) is unavailable to ordinary Android web pages.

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

The app uses the MIT license. The build includes license files for Tesseract.js, Tesseract.js Core, [Tesseract Fast English](https://github.com/tesseract-ocr/tessdata_fast/tree/4.1.0) and [ZXing WASM](https://github.com/Sec-ant/zxing-wasm). Product data comes from [Open Food Facts under the Open Database License](https://world.openfoodfacts.org/terms-of-use).
