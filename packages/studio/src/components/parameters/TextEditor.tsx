import {FieldMessage} from '@motionharness/ui/field';
import { useStudioI18n } from "../../lib/i18n.js";
import { useId, useRef } from "react";
import { Input } from "@motionharness/ui/input";
import { Textarea } from "@motionharness/ui/textarea";
import { Button } from "@motionharness/ui/button";
import { useValueDraft, type ValueEditorProps } from "./useValueDraft.js";
export function TextEditor({
  multiline = false,
  parse = (text: string) => text,
  ...props
}: ValueEditorProps<string> & {
  multiline?: boolean;
  parse?(text: string): string;
}) {
  const {text:tr}=useStudioI18n();
  const editor = useValueDraft({ ...props, format: (value) => value, parse }),
    id = useId(),
    suppressBlur = useRef(false),
    Control = multiline ? Textarea : Input;
  return (
    <div data-studio-value-draft={editor.dirty || editor.pending ? 'editing' : 'committed'}>
      <Control
        aria-label={props.label}
        value={editor.text}
        placeholder={props.mixed ? tr("多个值") : undefined}
        disabled={props.disabled || editor.pending}
        aria-invalid={Boolean(editor.error)}
        aria-describedby={editor.error ? id : undefined}
        onFocus={editor.begin}
        onChange={(event) => editor.change(event.target.value)}
        onBlur={() => {
          if (suppressBlur.current) {
            suppressBlur.current = false;
            return;
          }
          void editor.commit();
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            suppressBlur.current = true;
            editor.cancel();
            event.currentTarget.blur();
          } else if (
            event.key === "Enter" &&
            (!multiline || event.metaKey || event.ctrlKey)
          ) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      {editor.error && (
        <FieldMessage id={id} className="studio-field-error">
          {tr(editor.error)}
          <Button data-telemetry-id="components.parameters.text-editor.button.001" variant="ghost" size="xs" onClick={editor.cancel}>
            {tr("取消修改")}
          </Button>
        </FieldMessage>
      )}
    </div>
  );
}
