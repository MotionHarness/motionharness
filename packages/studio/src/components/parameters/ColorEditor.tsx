import {FieldMessage} from '@motionharness/ui/field';
import {ColorInput} from '@motionharness/ui/swatch';
import { useId } from "react";
import { useStudioI18n } from "../../lib/i18n.js";
import { Input } from "@motionharness/ui/input";
import { Button } from "@motionharness/ui/button";
import { useValueDraft, type ValueEditorProps } from "./useValueDraft.js";
let colorContext: CanvasRenderingContext2D | null | undefined;
export function colorPickerValue(value: string): {
  hex: string;
  alpha: string;
} {
  const match = /^#([a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.exec(value.trim());
  if (match) {
    let hex = match[1];
    if (hex.length < 5) hex = [...hex].map((c) => c + c).join("");
    return { hex: "#" + hex.slice(0, 6), alpha: hex.slice(6) || "ff" };
  }
  if (typeof document !== "undefined")
    try {
      colorContext ??= document.createElement("canvas").getContext("2d");
      if (colorContext) {
        colorContext.clearRect(0, 0, 1, 1);
        colorContext.fillStyle = "#000000";
        colorContext.fillStyle = value;
        colorContext.fillRect(0, 0, 1, 1);
        const channels = [...colorContext.getImageData(0, 0, 1, 1).data].map(
          (n) => n.toString(16).padStart(2, "0"),
        );
        return { hex: "#" + channels.slice(0, 3).join(""), alpha: channels[3] };
      }
    } catch {}
  return { hex: "#000000", alpha: "ff" };
}
export function ColorEditor(props: ValueEditorProps<string>) {
  const { text } = useStudioI18n();
  const editor = useValueDraft({
      ...props,
      format: (value) => value,
      parse: (text) => {
        if (
          !text.trim() ||
          !(typeof CSS !== "undefined" && typeof CSS.supports === "function"
            ? CSS.supports("color", text)
            : /^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(text))
        )
          throw new Error("请输入有效颜色");
        return text.trim();
      },
    }),
    id = useId();
  const color = colorPickerValue(
    editor.active &&
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("color", editor.text)
      ? editor.text
      : props.value,
  );
  return (
    <div data-studio-value-draft={editor.dirty || editor.pending ? 'editing' : 'committed'}>
      <div className="studio-color-editor">
        <ColorInput data-telemetry-id="components.parameters.color-editor.input.001"
          aria-label={text("{0}取色", [props.label])}
          value={color.hex}
          disabled={props.disabled || editor.pending}
          onFocus={editor.begin}
          onChange={(event) =>
            editor.change(
              event.target.value + (color.alpha === "ff" ? "" : color.alpha),
            )
          }
          onBlur={() => void editor.commit()}
        />
        <Input data-telemetry-id="parameter.color.value"
          aria-label={props.label}
          value={editor.text}
          placeholder={props.mixed ? text("多个值") : undefined}
          disabled={props.disabled || editor.pending}
          aria-invalid={Boolean(editor.error)}
          aria-describedby={editor.error ? id : undefined}
          onFocus={editor.begin}
          onChange={(event) => editor.change(event.target.value)}
          onBlur={() => void editor.commit()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              editor.cancel();
              event.currentTarget.blur();
            } else if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </div>
      {editor.error && (
        <FieldMessage id={id} className="studio-field-error">
          {text(editor.error)}
          <Button data-telemetry-id="components.parameters.color-editor.button.001" variant="ghost" size="xs" onClick={editor.cancel}>
            {text("取消修改")}
          </Button>
        </FieldMessage>
      )}
    </div>
  );
}
