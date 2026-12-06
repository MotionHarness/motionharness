import type { MhSourceComponentDefinition } from "@motionharness/sdk";
import { defaults, type TitleData } from "./defaults";
import { properties } from "./properties";
import { TitleView } from "./TitleView";
const identity = { version: "1.0.0", displayName: "Source title" };
export const titleComponent = {
  ...identity,
  id: "example.source-title",
  defaultData: defaults,
  editable: properties,
  render: TitleView,
  validate: (value: unknown): value is TitleData => !!value && typeof value === "object" && typeof (value as TitleData).title === "string" && typeof (value as TitleData).color === "string" && typeof (value as TitleData).scale === "number",
} satisfies MhSourceComponentDefinition<TitleData>;
