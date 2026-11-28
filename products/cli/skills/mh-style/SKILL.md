---
name: mh-style
description: Pick a visual and motion style reference from the MotionHarness template library when starting a new animation without an explicit style, or when the user asks to browse or switch styles.
metadata:
  version: "1.0.0"
---

# MotionHarness style selection

Use the template library as a visual and motion reference for a new project without forcing the user's content into the original template's structure.

## When to use and when to skip

- **Auto-triggered on a new project** (no explicit style or reference given): pick one strong match silently, build the first draft, and mention the referenced template name at handoff (noting the user can ask to switch styles).
- **User asks to browse or switch styles**: shortlist 2–3 distinct candidates (name, one-line style summary, and cover) for the user to choose before building.
- **Not signed in / offline**: if auto-triggered, skip style selection silently and author from scratch; if the user explicitly asked for template styles and is not signed in, run `mh auth login --no-wait` to guide sign-in first.

## 1. Browse and shortlist (cover 3-to-1)

Query the catalog with concise filters (use the returned `categories` dynamically rather than assuming a fixed list):

```sh
mh hub browse --query "<keywords>" --limit 8 --covers-dir .tmp/style-ref/covers
```

Use `--category <name>` or `--featured` when helpful. Pick the top 3 candidates from their title, summary and category. If you can view images, inspect the saved covers in `.tmp/style-ref/covers/` and choose the single best visual fit (or present 2–3 to the user when they asked to choose). If you cannot view images, choose from the metadata.

## 2. Capture style frames from the online runtime

Capture an evenly spaced contact sheet (5 frames, avoiding 0s and the very end) directly from the template's prebuilt online preview:

```sh
mh hub preview <template-id-or-link> --contact-sheet --output-dir .tmp/style-ref/<id>
```

Inspect the contact sheet and summarize a short style direction before authoring in the user's clean `mh new` project:

- **Palette and surface**: background tone, primary/accent colors, contrast, texture and visual density.
- **Typography character**: weight, tracking, and type family feel; match the same character for CJK/non-Latin copy rather than falling back to generic defaults.
- **Layout and hierarchy**: margins, framing, focal balance and information pacing.
- **Signature motion**: infer how elements actually move between frames (snap, spring, mask reveal, hard cut, camera push) instead of defaulting to generic fades.

## 3. Optional deep inspection (complex motion or text-only fallback)

Visual frames are usually enough to transfer style cleanly without being anchored to the reference's code structure. When a specific transition or complex effect (such as shaders, particles, or custom SVG/Canvas motion) is unclear from the overview:

1. Capture a denser local slice first:
   `mh hub preview <template-id-or-link> --times '[1.2,1.5,1.8,2.1]' --contact-sheet --output-dir .tmp/style-ref/<id>-detail`
2. If you still need implementation details—or cannot view images—fetch the reference source quietly into `.tmp/`:
   `mh hub import '<fixed-link>' --directory .tmp/style-ref-<id>-source --no-open`

Read only the relevant technique snippets and keep all reference files inside `.tmp/`. Return to `mh-author` to create, check and open the user's own project.
