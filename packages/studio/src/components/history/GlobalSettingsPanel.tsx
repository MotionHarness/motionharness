import type { ComponentProps } from "react";
import { ProjectNamePanel } from "./ProjectNamePanel.js";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel.js";

export function GlobalSettingsPanel(props: ComponentProps<typeof ProjectSettingsPanel> & {
  title: string;
  rename(title: string): Promise<void>;
}) {
  return <>
    <ProjectNamePanel key={props.contextKey} title={props.title} locked={props.locked} rename={props.rename} />
    <ProjectSettingsPanel {...props} />
  </>;
}
