# Template community

`mh hub` publishes a finished project to the MotionHarness template community. The
server rebuilds the archive in isolation, then a human reviewer approves it on the
website. Submit only when the user asks to publish or share a template there.

## Use a template

Open the project-independent Studio home with `mh studio home`. A copied
template prompt includes the fixed version link. On the machine where the user
authorized MotionHarness, use:

```sh
mh hub import '<fixed-version link>' --directory '<absolute path to a new project>'
```

Use the returned `directory` for subsequent editing commands. The import checks
the download and VMG, then opens the new project. If it returns `openError`, use
`mh open <directory>` to retry without downloading or unpacking again.

## Before submitting

Ask the user once, together:
- Title (required, up to 160 characters) and an optional description (up to 4000).
- License. Tell the user that a blank license uses MIT, and save any terms they choose.
- Attribution for third-party fonts, images, music or models, if any (up to 1000).
- Agreement that, after approval, anyone can play the template and download the
  complete editable `.vmg`.

The server installs dependencies only from the public npm registry and receives
nothing outside the archive. Keep local `file:` dependencies inside the project,
then pack it as described in `mh skill --reference rendering --section "Project packages"`.

## Prepare the original project and submit a verified package

Studio and the CLI use the same drafts. Check `mh hub draft --help`. To edit a
draft, use the current `id` and `revision` from the last reply.

Preparation edits the selected project in place. Review the code, sample data,
configuration, media, and metadata for personal information, credentials, and
private material. Consolidate duplicate logic and calculations through local
edits. Preserve project structure, playback, and asset references, prefer
lossless compression, and confirm changes that affect visuals or sound with
the author.

```sh
mh hub draft create --json '{"source":"/absolute/project-directory"}'
mh hub draft get --json '{"id":"<draft-id>"}'
mh hub draft inspect --json '{"id":"<draft-id>"}'
```

Creation links a draft to the project directory. For a `.vmg` that needs
editing, import it into Studio first. Use `get` to resume the draft and
`inspect` to check the size of its VMG. Studio creates the preparation marker
in the project when the user starts preparation. Report progress on that
marker and complete it by ID and request version in the same project. The
publication package omits local marker data.

Use `metadata` to save title, description, license, and attribution.
Set `templateId` to update an existing template you own.
Then `preview` reopens the exact packaged draft, `freeze` locks that verified
package for upload, and `submit` starts the review request. These operations
reuse the package while the project contents match. Run `status` to
refresh the same draft, or rerun `submit` with its unchanged revision if an
upload or response was interrupted. A rejected field can be edited and submitted
again; a request with an uncertain receipt must be resumed before changing it.
Templates already used to create projects stay pinned to their imported version.

## Submit

For an already verified VMG:

```sh
mh hub submit .tmp/project.vmg --title "…" --license "…"
```

Optional metadata flags include `--description` and `--attribution`. Add
`--template <templateId>` to update an existing template. Rerunning the same
package and metadata recovers the same request after a lost response.
Use `--new-attempt` only when you intentionally want a separate submission,
for example after cancelling the earlier one.

The command uploads, then waits for the server build, usually a few minutes and at
most 60. stderr gets one JSON line per phase change. Wait for the command to exit
with your tool's longest wait. stdout carries `status`, `submission` (`id`,
`templateId`, `reviewReason`, `job`), `next` and, after a failure, `diagnostics`.
Follow `next`.

| `status` | Action |
| --- | --- |
| `pending_review` | Done. Give the user the submission `id`; a reviewer decides on the website. |
| `failed`, `submission.job.retryable` true | Temporary server fault: `mh hub retry <id>` once. |
| `failed` | Read each diagnostic's `phase`, `code` and `message`, fix the project, pack again and submit with `--template`. |
| `processing` | Still building after the wait limit: `mh hub status <id>` later. |
| `rejected` | Show `reviewReason`; submit a fixed version only if the user wants. |

## Errors

Errors print `{"error","message"}` on stderr and exit non-zero.
- `login_required` or `invalid_token`: run `mh auth login --no-wait`, give the user its
  `verificationUriComplete` to confirm in their browser, run `mh auth wait`, then submit again.
- `submissions_disabled` or `hub_disabled`: the community is not accepting
  submissions; tell the user and stop.
- `submission_limit`, `daily_upload_limit`, `rate_limited`, `upload_too_large`: a quota;
  relay `message` instead of retrying.
- Anything else: relay `message`.

## Other commands

`mh hub status <id>` and `mh hub list` read submissions. `mh hub cancel <id>` stops one,
on request only. Review, withdrawal and roles are website-only.
