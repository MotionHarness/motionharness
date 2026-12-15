---
name: mh-style
description: Match reusable Motion Hub templates, extract reusable components, or pick a visual and motion style reference when starting a new animation, adding a reusable module, or browsing styles.
metadata:
  version: "1.2.0"
---

# MotionHarness Hub template, component and style selection

Use the Motion Hub template library to reuse a matching template directly, extract a reusable component into an existing project, or distill a visual and motion style reference for a fresh project.

## When to use and when to skip

- **Auto-triggered on a new project** (no explicit style or reference given): browse the recommended pool, choose the best reuse mode (direct template reuse when structure and `reusable.editableParams` match, or pure style reference otherwise), and mention the referenced template name (or names) at handoff.
- **Adding a visual module/component to an existing project**: search for a matching template or Pro component (`reusable.components` / `reusable.editableParams`), extract the needed module via `.tmp/`, and keep the existing project intact.
- **User asks to browse or switch templates/styles**: shortlist 2–3 distinct candidates (title, cover, editable fields if available, and one-line summary) for the user to choose before building.
- **Not signed in**: do **not** silently skip when `mh hub browse` returns `login_required` or `invalid_token`. Run `mh auth login --no-wait`, send the returned `verificationUriComplete` link to the user, explain that signing in unlocks automatic Motion Hub template/component reuse and style references, and ask if they want to sign in now. If they confirm, run `mh auth wait` and continue the exact same `browse -> preview / import` flow. If the user asks to skip, author from scratch and do not prompt for sign-in again in the same session.
- **Offline / network unreachable**: if auto-triggered and MotionHarness cannot be reached, skip silently and author from scratch.

## 1. Browse and shortlist (cover 3-to-1)

Every template has one **purpose** (what the video is for) and one to three **styles** (what it looks like). Decide both from the request before browsing, and use the `purposes` and `styles` ids that `mh hub browse` returns rather than assuming a fixed list:

- **Purpose**: the video's main job, for example `product`, `data`, `explainer`, `packaging`. Leave it out when the request does not make it clear. Do not guess `other`.
- **Styles**: one or two looks that fit the request, for example `dark` + `tech`. Brightness (`bright` or `dark`) is the most telling one when the user mentions a mood.

Always browse the **recommended pool** first. It holds the editors' picks and the templates that were popular in the last 30 days, both equally, so every candidate has already been vetted by people. Never pick from the latest submissions blindly: unreviewed taste is where weak references come from.

```sh
mh hub browse --recommended --purpose <purpose> --styles <style1,style2> --limit 8 --covers-dir .tmp/style-ref/covers
```

`--styles` matches a template that has any of the listed styles. Each item may include `projectType` and a `reusable` summary (`width`, `height`, `duration`, `fps`, `editableParams`, `components`) so you can judge direct template/component reusability before downloading `.vmg`. You can also add `--query <keyword>` or `--project-type pro` when looking for a specific editable template or component. The result includes `favoriteCount` and `publishedAt`; use them to break ties between equally good fits, preferring the more popular and more recent one.

**Use both axes together.**

1. Prefer a template that fits both the purpose and the style.
2. If none does, take two references from the recommended pool and give each a role: the **purpose** match decides structure, pacing and information hierarchy (shot length, how content is laid out and revealed); the **style** match decides palette, type character, surface and motion feel. Run `--purpose` and `--styles` as separate queries, and say at handoff what each reference contributed.
3. If the pool has nothing, widen in this order: drop `--styles` (keep the purpose, since the purpose decides structure and is hard to repair later), then drop `--purpose` (keep the styles), and only then drop `--recommended` and use `--sort hot`. Stay off `--sort latest`.

Pick the top 3 candidates from their title, summary, purpose, styles and `reusable` metadata. If you can view images, inspect the saved covers in `.tmp/style-ref/covers/` and choose the best visual fit (or present 2–3 to the user when they asked to choose). If you cannot view images, choose from the metadata. `--featured` is still available to look at editors' picks only.

## Reuse modes: template, component, or style

After shortlisting candidates, pick the mode that fits the task best:

1. **Direct template reuse**: choose this when starting a new project whose structure matches a candidate closely—especially a `pro` template whose `reusable.editableParams` already cover the user's copy, assets or colors (or a matching `standard` template). Present 1–3 candidates (title, cover, editable fields, `fixedLink`) or import directly when the match is unambiguous:
   ```sh
   mh hub import '<fixed-link>' --directory '<new-project-directory>'
   ```
   Then update the imported project's copy, assets and parameters instead of rebuilding from scratch.
2. **Partial component or module extraction**: choose this when editing an existing project or when only one visual module/effect from a template is needed (`reusable.components` or `reusable.editableParams` matches the requested module). Unpack the reference cleanly under `.tmp/` without opening Studio:
   ```sh
   mh hub import '<fixed-link>' --directory .tmp/hub-ref-<id> --no-open
   ```
   Extract and adapt only the needed component or animation snippet into the user's project, keep all downloaded reference files under `.tmp/`, and preserve the template's `license` and `attribution`.
3. **Pure style reference**: choose this when no template fits the structure directly. Follow section 2 below to capture frames from the online runtime and author a clean `mh new` project in that visual and motion direction.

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
