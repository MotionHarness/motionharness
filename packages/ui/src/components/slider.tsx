// Adapted from shadcn/ui (MIT). See SHADCN_PROVENANCE.md.
"use client"

import * as React from "react"
import { cn } from "../lib/utils.js"
import { Slider as SliderPrimitive } from "radix-ui"

type SliderAppearance = "default" | "fader"
type SliderTrackAppearance = "line" | "well"

function Slider({
  className,
  appearance = "default",
  trackAppearance = "line",
  defaultValue,
  value,
  min = 0,
  max = 100,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & { appearance?: SliderAppearance; trackAppearance?: SliderTrackAppearance }) {
  const _values = React.useMemo(
    () =>
      Array.isArray(value)
        ? value
        : Array.isArray(defaultValue)
          ? defaultValue
          : [min, max],
    [value, defaultValue, min, max]
  )

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      data-appearance={appearance}
      data-track-appearance={trackAppearance}
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      className={cn(
        "relative flex w-full touch-none items-center select-none data-[disabled]:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-44 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col",
        className
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className={cn(
          "relative grow overflow-hidden rounded-full bg-muted data-[orientation=horizontal]:h-1.5 data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-1.5"
        )}
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className={cn(
            "absolute bg-primary data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full"
          )}
        />
      </SliderPrimitive.Track>
      {Array.from({ length: _values.length }, (_, index) => (
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          key={index}
          aria-label={props['aria-label'] ? (_values.length>1 ? `${props['aria-label']} ${index+1}` : props['aria-label']) : undefined}
          aria-labelledby={props['aria-labelledby']}
          className="block size-4 shrink-0 rounded-full border border-primary bg-white shadow-sm ring-ring/50 transition-[color,box-shadow] hover:ring-4 focus-visible:ring-4 focus-visible:outline-hidden disabled:pointer-events-none disabled:opacity-50"
        />
      ))}
    </SliderPrimitive.Root>
  )
}

/** Native range semantics for hosts that own a draft/commit gesture lifecycle. */
function RangeInput({ className, appearance = "default", ...props }:
  Omit<React.ComponentProps<"input">, "type"> & { appearance?: SliderAppearance }) {
  return <input {...props} type="range" data-slot="range-input" data-appearance={appearance}
    className={cn("w-full", className)} />
}

export { Slider, RangeInput, type SliderAppearance, type SliderTrackAppearance }
