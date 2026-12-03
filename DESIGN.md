# Design

A shopper holds an Android phone up to a shelf. Chrome shows live video, and the page marks each price tag in the frame with its checked unit price. The shell is `index.html` and `src/style.css`. It has no script of its own. `src/app.ts` drives it.

## Strategy

- **Camera layout people already know.** Status and torch sit on top. The viewfinder fills the middle. The bottom row is last shot, shutter, Compare, in the places a Samsung camera puts gallery, shutter and flip.
- **Its own look.** Paper on ink, bold numerals like a printed shelf ticket, and a sorted-bars icon for Compare. The chrome has no colour at all.
- **Colour means a scan result, nothing else.** Green says the numbers agree. Red says the unit price is wrong. Amber says the read needs a check. Each state also has its own border style and glyph, so it survives glare and colour blindness.
- **The answer sits on the tag it belongs to.** Each read is a ring around the tag, and its caption touches that ring like a tab. There are no leader lines and no side list, so tags in the same frame cannot swap answers.
- **Only a mismatch shouts.** A red caption is filled and its tag is tinted. Every other caption is dark. A shelf of correct tags stays quiet.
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

- `overlay.ts` makes each caption 32 px tall and puts it 8 px from its box. The ring is drawn 8 px outside the box so the two touch. Change one number and you must change the other in `.tag-overlay::before`.
- `overlay.ts` budgets caption width in px. The caption font is 14 px on purpose and does not follow the phone's text size.
- Compare rows arrive sorted. The first `.compare-row` after a `.compare-group` gets the inverted price, which marks the cheapest.
- The camera uses `object-fit: cover`. `#photo-preview` and `#capture-image` use `contain`.

## Acceptance

1. At 360 by 640 CSS pixels nothing scrolls sideways, the 3 action pills fit one row and the shutter is 76 px wide. Every other control is at least 44 px.
2. Before permission, the viewfinder explains the check, says that video stays on the phone and offers Start camera. Open photo, Try sample and Type it in need no permission.
3. Each caption touches its own ring and sits clear of the printed numbers.
4. A shot never pauses the video.
5. With reduced motion on, nothing scales or slides.
6. Compare opens as a bottom sheet over a dimmed viewfinder and closes on the back gesture or an outside tap.
7. Landscape keeps the viewfinder full height with the controls in a right-hand column.

## Limits

Built for current Android Chrome. `closedby`, `overlay` transitions, `:has()` and CSS nesting have no fallback for older browsers. Checked in desktop Chrome at phone sizes with the sample image. Not yet run on a phone, so the torch, safe-area padding and Roboto rendering are unchecked.
