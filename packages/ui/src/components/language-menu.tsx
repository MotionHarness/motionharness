"use client";

import { ChevronDown, Globe } from "lucide-react";
import type { ComponentProps } from "react";
import { UiSurface } from "../provider.js";
import { CornerFrame } from "./decoration.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./dropdown-menu.js";

const languages = { "zh-CN": "中文", en: "English" } as const;
type Language = keyof typeof languages;

type LanguageMenuProps = Omit<ComponentProps<"button">, "aria-label" | "children" | "type" | "value"> & {
  label: string;
  value: Language;
  onValueChange: (value: Language) => void;
};

export function LanguageMenu({ label, value, onValueChange, ...triggerProps }: LanguageMenuProps) {
  const language = languages[value];
  return <UiSurface data-mh-ui-language-switcher="">
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <CornerFrame asChild tone="neutral">
          <button {...triggerProps} type="button" data-mh-ui-language-trigger="" aria-label={`${label}, ${language}`}>
            <Globe size={15} aria-hidden="true"/>
            <span lang={value}>{language}</span>
            <ChevronDown data-mh-ui-language-chevron="" size={12} aria-hidden="true"/>
          </button>
        </CornerFrame>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-mh-ui-language-menu="" align="end" sideOffset={8} collisionPadding={8}>
        <DropdownMenuRadioGroup value={value} onValueChange={next => onValueChange(next as Language)}>
          <DropdownMenuRadioItem value="zh-CN" lang="zh-CN">{languages["zh-CN"]}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="en" lang="en">{languages.en}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  </UiSurface>;
}
