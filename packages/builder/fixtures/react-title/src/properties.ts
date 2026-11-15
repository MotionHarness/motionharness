import type { MhEditableProperty } from "@motionharness/sdk";
const sizing = [{ path: "scale", label: "Scale", control: "number", min: 0.5, max: 2, step: 0.1 }] satisfies MhEditableProperty[];
export const properties = [
  { path: "title", label: "Title", control: "text", keyframeable: false },
  { path: "color", label: "Color", control: "color" },
  ...sizing,
] satisfies MhEditableProperty[];
