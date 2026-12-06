# Studio brand sources

The source files in this directory reproduce the existing Studio artwork.
They are maintained in this repository; generating Studio's brand module and
texture CSS does not require external asset checkouts, installed fonts or image tools.

```sh
node packages/studio/scripts/build-brand.mjs
node packages/studio/scripts/build-brand.mjs --check
```

`symbol.svg` is MotionHarness's vector symbol. `wordmark-data.json` stores the
geometric Latin wordmark outlines, placement and animation guides.
`wordmark-chinese.json` stores the two outlined characters used in the brand
artwork. `motion-hub-wordmark.svg` is the vector wordmark for Motion Hub. See
the font attribution and trademark notice below.

The four WebP texture files (`textures/stone.webp`, `textures/rock.webp`,
`textures/grunge.webp`, and `textures/sun.webp`) are MotionHarness-authored
generated texture assets (light stone, dark rock, grunge, and sun), not
third-party stock photographs. They are maintained directly in this repository
under the package's `GPL-3.0-only` license; `scripts/build-brand.mjs` embeds
these bytes into `src/styles/textures.css` without resizing or re-encoding.

## Chinese lettering

The two outlined brand characters, 帧 and 驭, were rendered using OPPO Sans 4.0
at weight 700. Copyright © 2019–2024 OPPO. The upstream font is not included
or relicensed as part of this repository; the JSON contains fixed brand artwork,
not an installable font or a font subset.

OPPO's [official font page](https://www.coloros.com/article/A00000074/)
permits personal and commercial use and specifies restrictions on modifying,
selling and redistributing the font. Obtain the font from that page if new
lettering needs to be rendered. Preserve this attribution with the artwork.

## Trademarks (GPL-3.0-only Section 7(e))

The MotionHarness and Motion Hub names, logos, and brand artwork in this
directory (`symbol.svg`, `wordmark-data.json`, `wordmark-chinese.json`,
`motion-hub-wordmark.svg`, and the fixed OPPO Sans 4.0 letterform outlines) are
not granted for trademark or endorsement use under the repository's code
licenses, except as needed for reasonable and customary factual attribution.
