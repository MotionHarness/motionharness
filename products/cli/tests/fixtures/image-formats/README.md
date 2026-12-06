# Image format regression fixtures

- `preview.gif`: existing repository 1×1 GIF fixture from baseline a128dca.
- `animated.gif`: generated 1×1 two-frame GIF, red then blue, 100ms per frame. It checks that managed GIF presentation does not advance on wall time.
- `preview.svg`: generated 80×60 rectangle with a quoted local gradient reference.
- `preview.avif`: generated 64×48 solid RGB(36,190,100), Pillow 11.3 AVIF encoder, quality 95. The historical AVIF fixture was unsuitable for the Chrome decoding gate; this fixture is verified by real browser decoding.

GIF originals retain their bytes; SDK Image selects decoded frames using MotionHarness time. Asset thumbnails remain static posters. This fixture checks import and the two-frame MotionHarness seek path; richer duration/disposal fixtures live in packages/core/tests/fixtures/gif. ImageDecoder reference: https://www.w3.org/TR/webcodecs/#image-decoding
