# Keyframe clipboard contract

The clipboard stores keyframe snapshots. Copying does not change the document;
cutting first captures the snapshot and then uses the existing selection removal
operation. Pasting does not depend on the original keys still existing or having
the same values. Pasted keys are ordinary project data and persist through saves,
undo/redo and project packing.

`CopiedKeyframe` is declared by the SDK and re-exported from
`@motionharness/core/composition-keyframes`. Each record contains the destination
`instanceId` and parameter/effect or native `time-remap` channel, a nonnegative
`offset` relative to the earliest copied key, `value`, and `easing`. Parameter
records may also contain `loop`. Native time-remap records have a
numeric value and cannot carry parameter, effect or loop fields.

The shared `keyframes/selection` mutation accepts:

```json
{
  "operation": "paste",
  "time": 1.5,
  "timeSpace": "project",
  "keyframes": [
    {
      "instanceId": "INSTANCE_ID",
      "parameter": "x",
      "offset": 0,
      "value": 24,
      "easing": "ease-out"
    }
  ],
  "expectedRevision": 12
}
```

The operation belongs to the existing atomic batch and component-command
systems. It takes snapshots instead of `keys` identifying a live
selection. The kernel generates fresh key IDs. A loop is restored only if its destination track no longer
exists; pasting into an existing track retains that track's loop.

Project paste preserves the copied project offsets and clamps the complete set
to the composition window, as selection copy does. Native time curves are pasted
from ancestors to descendants before ordinary keys are placed using the final
clocks. Local paste permits negative local time but requires one instance and
one clock domain: content keys or native input-time keys.

Collisions with existing keys or between pasted keys reject the complete
transaction. Paste does not overwrite keys or recreate missing instances or
effects. Destination parameter types, computed-output ownership, linked-video
source timing and component control scope use the existing editing rules.
