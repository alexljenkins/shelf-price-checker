# Design

A shopper aims an Android phone at a shelf. Chrome shows live video. The page reads a frame and displays the values below the viewfinder. The shell is `index.html` and `src/style.css`. `src/app.ts` drives it.

## Strategy

- **Camera layout people already know.** Status and torch sit on top. The viewfinder fills the middle. The bottom row is last shot, shutter, Compare, in the places a Samsung camera puts gallery, shutter and flip.
- **Its own look.** Paper on ink, bold numerals like a printed shelf ticket, and a sorted-bars icon for Compare. The chrome has no colour at all.
- **A result stays visible while the camera moves.** The panel keeps the last successful read and gives each tag its own card.
- **The card shows the evidence.** Shelf price, pack size, printed unit price and calculated unit price stay separate. The card names the verdict and uses colour to reinforce it.
- **Video never stops.** A shot flashes for 165 ms above the video, the shutter compresses and a ring marks the thumbnail slot. No dialog opens on its own.

## What the shell reads

| `app.ts` does | Shell shows |
| --- | --- |
| Sets `hidden` on `#camera-start` | Onboarding goes away. Remove `hidden` and it returns |
| Sets `data-source="camera"` on `body` | The status dot fills and pulses |
| Removes `hidden` from `#photo-preview` and `#resume-camera` | The photo covers the video with Back to camera over it |
| Enables `#torch`, flips `aria-pressed` | Torch button, inverted when on. Disabled means invisible |
| Animates the opacity of `#capture-flash` | White flash. With reduced motion the shell draws a thin frame while the shutter is held |
| Sets `src` on `#capture-thumb`, enables its parent button | Thumbnail fills the dashed slot on the left |
| Sets `disabled` on `#shutter` | Dimmed shutter |
| Calls `showModal()` on `#compare`, `#review`, `#capture-preview` | 2 bottom sheets and a full-screen viewer |

The shell styles the classes that `overlay.ts`, `compare.ts` and `review.ts` already emit. It adds 2 optional controls that `app.ts` looks for, `#manual-button` and `#compare-deals`.

## Couplings to keep

- The last scan panel reserves space while the camera runs so new results do not change its crop.
- Compare rows arrive sorted. The first `.compare-row` after a `.compare-group` gets the inverted price, which marks the cheapest.
- The camera and photos use `object-fit: contain` so the preview shows the same full frame that the scanner reads.

## Acceptance

1. At 360 by 640 CSS pixels nothing scrolls sideways, the 3 action pills fit one row and the shutter is 76 px wide. Every other control is at least 44 px.
2. Before permission, the viewfinder explains the check, says that video stays on the phone and offers Start camera. Open photo, Try sample and Type it in need no permission.
3. A result stays visible below the viewfinder if the next camera frame has no label. Saved photo captions leave the printed numbers clear.
4. A shot never pauses the video.
5. With reduced motion on, nothing scales or slides.
6. Compare opens as a bottom sheet over a dimmed viewfinder and closes on the back gesture or an outside tap.
7. Landscape keeps the viewfinder full height with the controls in a right-hand column.

## Limits

Built for current Android Chrome. `closedby`, `overlay` transitions, `:has()` and CSS nesting have no fallback for older browsers. Checked in desktop Chrome at phone sizes with the sample image. Not yet run on a phone, so the torch, safe-area padding and Roboto rendering are unchecked.
