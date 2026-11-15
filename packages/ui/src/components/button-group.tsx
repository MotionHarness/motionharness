import type { ComponentProps } from "react";
import { cn } from "../lib/utils.js";

/** Groups native buttons and controls without changing their keyboard behavior. */
function ButtonGroup({
  className,
  variant = "joined",
  orientation = "horizontal",
  tone = "neutral",
  size,
  ...props
}: ComponentProps<"div"> & {
  variant?: "joined" | "separated" | "segmented";
  orientation?: "horizontal" | "vertical";
  tone?: "neutral" | "action";
  size?: "xs" | "sm" | "default" | "lg";
}) {
  return <div role="group" {...props} data-slot="button-group" data-variant={variant}
    data-orientation={orientation} data-tone={tone} data-size={size} className={cn("inline-flex shrink-0 items-center", className)} />;
}

export { ButtonGroup };
