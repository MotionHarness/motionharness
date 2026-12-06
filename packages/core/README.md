# MotionHarness Core

Workspace instance-document engine (`GPL-3.0-only`) for React compositions. It owns defaults, stable instance identity, parameter validation, keyframes, local-time evaluation and contract migration. Root/composition entries are pure data operations. Explicit composition-runtime, composition-resources and composition-frames entries provide browser rendering, original loading and asynchronous frame preparation.

CLI owns persistence, history, workspace coordination and export snapshot coordination. SDK declares capabilities; Studio and CLI share the Core edit rules. No old custom-node registry or MHC compatibility path remains.

Frame scopes expose two readiness modes. `wait({ mode: "preview" })` waits for
registered drawing/media work and any chained tasks, without a paint delay.
`wait()` (or `mode: "capture"`) retains the two-rAF stability barrier used by
validation and export. Both propagate failures, cancellation and timeout. Preview
readiness is a completed-work receipt, not proof of compositor presentation.
