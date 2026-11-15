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
- License (required). The user chooses it; never pick one for them.
- Attribution for third-party fonts, images, music or models, if any (up to 1000).
- Agreement that, after approval, anyone can play the template and download the
  complete editable `.vmg`.

The server installs dependencies only from the public npm registry and receives
nothing outside the archive. Keep local `file:` dependencies inside the project,
then pack it as described in `mh skill --reference rendering --section "Project packages"`.

## Prepare and submit an independent copy

Studio and the CLI use the same drafts. Check `mh hub draft --help`. Each write
requires the current `id` and `revision` from the last reply.

```sh
mh hub draft create --json '{"source":"/absolute/project-or-input.vmg"}'
mh hub draft get --json '{"id":"<draft-id>"}'
mh hub draft process --json '{"id":"<draft-id>","revision":1,"items":[{"path":"photo.png","action":"optimize"}]}'
```

Creation checks the actual VMG size and strips the author's practice/review
markers from the publishing copy. Optional processing can optimize or restore
individual items or replace media with a same-format file. Images keep their
size unless you pass an explicit `maxEdge` in the item. Use `get` to read the
durable task's state after closing Studio or starting another CLI process, and
`cancel` with its `taskId` to stop processing. If the report lists opaque source
references, fix the reference in the draft directory and run `inspect` again.
The original project stays intact.

Use `metadata` to save title, description, license, attribution and optional
`externalSourceUrl`. Set `templateId` to update an existing template you own.
Then `preview` reopens the exact packaged draft, `freeze` locks that verified
revision for upload, and `submit` starts the review request. Run `status` to
refresh the same draft, or rerun `submit` with its unchanged revision if an
upload or response was interrupted. A rejected field can be edited and submitted
again; a request with an uncertain receipt must be resumed before changing it.
Templates already used to create projects stay pinned to their imported version.

## Submit

For an already verified VMG:

```sh
mh hub submit .tmp/project.vmg --title "…" --license "…"
```

Optional metadata flags include `--description`, `--attribution` and
`--external-source-url` if your account has permission. Add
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
