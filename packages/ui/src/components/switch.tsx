// Adapted from shadcn/ui (MIT). See SHADCN_PROVENANCE.md.
"use client"

import * as React from "react"
import { cn } from "../lib/utils.js"
import { Switch as SwitchPrimitive } from "radix-ui"

function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer inline-flex shrink-0 rounded-full transition-colors outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb data-slot="switch-thumb"/>
    </SwitchPrimitive.Root>
  )
}

export { Switch }
