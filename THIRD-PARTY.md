# Attribution and licenses

Exam Trainer is licensed under AGPL-3.0-only (see `LICENSE`), the same license as
LearnHarness.

## Drawing sheet (adapted mechanics)

The drawing sheet (`src/sheet.js`) follows the stroke mechanics of the LearnHarness
Core Drawing Pad (pressure-sensitive strokes, whole-stroke erasing, undo) and the
Drawing Pad (Images) community plugin (inserted images, move/resize, invert, colour
swatches).

- LearnHarness: https://github.com/amosblomqvist/learnharness
- License: AGPL-3.0-only

## pdf.js 6.5.438

https://github.com/mozilla/pdf.js (package `pdfjs-dist`)

Apache-2.0 licensed. Bundled into `main.js` to render and read PDF pages. Its license
and the licenses of its bundled fonts, CMaps and WebAssembly decoders are copied to
`dist/assets/` during the build.
