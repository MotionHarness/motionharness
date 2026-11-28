"use client";

import { Globe } from "lucide-react";
import type { ComponentProps } from "react";
import { UiSurface } from "../provider.js";

const languages = { "zh-CN": "中文", en: "English" } as const;
type Language = keyof typeof languages;

type LanguageMenuProps = Omit<ComponentProps<"button">, "aria-label" | "children" | "type" | "value"> & {
  label: string;
  value: Language;
  onValueChange: (value: Language) => void;
};

export function LanguageMenu({ label, value, onValueChange, onClick, ...triggerProps }: LanguageMenuProps) {
  const next: Language = value === "zh-CN" ? "en" : "zh-CN";
  const nextLabel = next === "en" ? "EN" : "中文";
  return <UiSurface data-mh-ui-language-switcher="">
    <button
      {...triggerProps}
      type="button"
      data-mh-ui-language-trigger=""
      aria-label={`${label}, ${languages[value]}`}
      title={next === "en" ? "Switch to English" : "切换为中文"}
      onClick={event => {
        onClick?.(event);
        if (!event.defaultPrevented) onValueChange(next);
      }}
    >
      <Globe size={15} aria-hidden="true"/>
      <span lang={next}>{nextLabel}</span>
    </button>
  </UiSurface>;
}
