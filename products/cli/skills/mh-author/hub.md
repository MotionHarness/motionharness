# Template community

`mh hub` publishes a finished project to the MotionHarness template community. The
server rebuilds the archive in isolation, then a human reviewer approves it on the
website. Submit only when the user asks to publish or share a template there.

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

## Submit

```sh
mh hub submit .tmp/project.vmg --title "…" --license "…" [--description "…"] [--attribution "…"]
```

Add `--template <templateId>` to publish a new version of a template this user
already owns; every result includes `submission.templateId`.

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
