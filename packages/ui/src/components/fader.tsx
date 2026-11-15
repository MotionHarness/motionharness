import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/utils.js";
import { Slider, type SliderTrackAppearance } from "./slider.js";

type FaderProps = Omit<ComponentProps<typeof Slider>, "appearance" | "trackAppearance" | "children"> & {
  track?: SliderTrackAppearance;
  density?: "comfortable" | "compact";
  readout?: ReactNode;
};

/** A raised slider with its own endpoint clearance, backplate and optional readout. */
function Fader({
  className,
  style,
  track = "line",
  density = "comfortable",
  readout,
  orientation = "horizontal",
  disabled,
  ...props
}: FaderProps) {
  return <span data-slot="fader" data-track={track} data-density={density}
    data-orientation={orientation} data-disabled={disabled ? "" : undefined}
    data-has-readout={readout !== undefined ? "" : undefined}
    className={cn(className)} style={style}>
    <Slider {...props} appearance="fader" trackAppearance={track}
      orientation={orientation} disabled={disabled} />
    {readout !== undefined && <span data-slot="fader-readout">{readout}</span>}
  </span>;
}

export { Fader, type FaderProps };
