# MotionHarness CEF Worker

Thin cross-platform off-screen rendering helper built against the official Chromium Embedded Framework (CEF) C++ SDK (`libcef_dll_wrapper`).

It is **not** linked into or bundled with `@motionharness/cli`. Instead, `products/cli/release/cef/` builds and packages `mh-cef-worker` alongside the pinned CEF runtime per platform, and `mh-managed-assets::cef` downloads and verifies it on demand.

## Wire Protocol (`protocolVersion: 1`)

- Requests on `stdin`: `[u32le meta_len][UTF-8 JSON]`
- Responses on `stdout`: `[u32le meta_len][u32le bin_len][UTF-8 JSON][raw binary]`
- Standard I/O is duplicated onto non-inheritable descriptors before `CefInitialize` so Chromium logs and subprocesses cannot corrupt the binary stream.
