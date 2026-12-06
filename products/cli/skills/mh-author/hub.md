# Template community

`mh hub` publishes a finished project to the MotionHarness template community. Public
submissions build locally, upload the original `.vmg` together with the verified Hub
runtime artifacts, then wait for human review on the website.

## Use a template

Open the project-independent Studio home with `mh studio home`. A copied template
prompt includes the fixed version link. On the machine where the user authorized
MotionHarness, use:

```sh
mh hub import '<fixed-version link>' --directory '<absolute path to a new project>'
```

Use the returned `directory` for subsequent editing commands. The import checks the
download and VMG, then opens the new project. If it returns `openError`, use
`mh open <directory>` to retry without downloading or unpacking again.

## Before submitting

Ask the user once, together:

- Title, up to 160 characters.
- Optional description, up to 4000 characters.
- License. A blank license uses MIT.
- Attribution for third-party fonts, images, music or models, up to 1000 characters.
- Agreement that, after approval, anyone can play the template and download the complete editable `.vmg`.

The server validates the submitted archive, manifest, file inventory, MIME types,
hashes and project metadata. It performs static validation and manual review without
executing the uploaded author build. Keep local `file:` dependencies inside the
project, then pack the source as described in `mh skill --reference rendering --section "Project packages"`.

## Build and submit a local runtime

Prepare a completed Hub runtime directory with this layout:

```text
hub-runtime/
├── manifest.json
├── cover.png
└── files/
    ├── experience.html
    ├── frame.html
    └── ...
```

`manifest.json` must use the `mh-template-runtime` version `1` format. Its `files`
entries must match every file below `files/`, including `experience.html`,
`frame.html` and `cover.png`. The manifest records each file's byte count, MIME type
and SHA-256, plus the source SHA-256, toolchain digest and Standard or Pro project
metadata. The local build tool that produced the runtime owns these values.

The CLI combines the original VMG and runtime directory into one fixed upload archive:

```sh
mh pack demo.vmg
mh hub build demo.vmg --output /absolute/path/to/hub-runtime
mh hub submit demo.vmg \
  --artifacts /absolute/path/to/hub-runtime \
  --title "Title" \
  --license MIT \
  --description "..." \
  --attribution "..."
```

`mh hub build` produces the runtime directory for Standard and Pro projects. Pro builds install the locked project dependencies with lifecycle scripts disabled before compiling the source. `--artifacts` requires `manifest.json`, `cover.png` and `files/`. The CLI records the
original VMG size and hash separately from the archive size and hash. The server
unpacks the archive into a private temporary directory, verifies the source hash,
validates the runtime manifest and inventory, stores verified artifacts, and moves a
successful submission to `pending_review`.

The CLI uploads through the short-lived grant returned by the server. The object store
receives only the grant headers. The server never receives CLI credentials in that
request.

## Prepare the original project and submit a verified package

Studio and the CLI use the same drafts. Check `mh hub draft --help`. To edit a draft,
use the current `id` and `revision` from the last reply.

Preparation edits the selected project in place. Review the code, sample data,
configuration, media and metadata for personal information, credentials and private
material. Consolidate duplicate logic and calculations through local edits. Preserve
project structure, playback and asset references, prefer lossless compression, and
confirm changes that affect visuals or sound with the author.

```sh
mh hub draft create --json '{"source":"/absolute/project-directory"}'
mh hub draft get --json '{"id":"<draft-id>"}'
mh hub draft inspect --json '{"id":"<draft-id>"}'
```

Creation links a draft to the project directory. For a `.vmg` that needs editing,
import it into Studio first. Use `metadata` to save title, description, license,
attribution, and an optional template ID. `preview` reopens the exact package and
verifies rendered frames. `freeze` locks that package for upload. The direct
`hub submit --artifacts` command remains the local-build submission path.

## Submit and track

For a prepared local runtime:

```sh
mh hub status <submissionId>
mh hub list
mh hub retry <submissionId>
mh hub cancel <submissionId>
```

Use `--no-wait` when the upload should return immediately. A retryable failure can be
retried with the same frozen local archive. A permanent validation failure requires a
new local build and a new submission attempt.

| `status` | Action |
| --- | --- |
| `pending_review` | Done. Give the user the submission ID. A reviewer decides on the website. |
| `failed`, retryable | Retry once with `mh hub retry <id>`. |
| `failed` | Read diagnostics, fix the local build or metadata, then submit a new archive. |
| `processing` | Check `mh hub status <id>` later. |
| `rejected` | Show `reviewReason`; submit a corrected version when the user wants. |

## Build mode

Public template submissions use local builds. Run `mh hub build` and submit with
`--artifacts` so the server receives the source and verified runtime archive. The
server validates and stores the uploaded runtime without executing an author build.

Cloud Project pushes use the same local build path automatically. `mh cloud push`
creates the runtime locally, uploads the fixed archive, and waits for server-side
validation and artifact storage.

## Errors

Errors print `{"error","message"}` on stderr and exit non-zero.

- `login_required` or `invalid_token`: run `mh auth login --no-wait`, give the user its `verificationUriComplete` to confirm in the browser, run `mh auth wait`, then submit again.
- `local_build_required`: add `--artifacts` with a completed Hub runtime directory.
- `archive_invalid`, `manifest_invalid` or `artifact_inventory_mismatch`: rebuild the local runtime and check the fixed directory layout.
- `submissions_disabled` or `hub_disabled`: the community is not accepting submissions. Tell the user and stop.
- `submission_limit`, `daily_upload_limit`, `rate_limited` or `upload_too_large`: relay the message instead of retrying.
- Anything else: relay the message.

## Other commands

`mh hub browse` lists published templates with concise summaries and optional cover downloads (`--covers-dir`), `mh hub preview <template-or-link>` captures reference frames directly from the online runtime (`--contact-sheet`), and `mh hub import --no-open` unpacks a fixed version without opening Studio. `mh hub status <id>` and `mh hub list` read submissions. Review, withdrawal and roles are website-only.
