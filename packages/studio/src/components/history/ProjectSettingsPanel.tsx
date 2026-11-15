import { InspectorSection } from "../common/InspectorSection.js";
import { useRef, useState } from "react";
import type { CompositionDocument } from "@motionharness/core/composition";
import { useStudioI18n } from "../../lib/i18n.js";
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";

type Settings = CompositionDocument["settings"];
const fields = [
  ["width", "宽度（px）"],
  ["height", "高度（px）"],
  ["duration", "时长（秒）"],
  ["fps", "FPS"],
] as const;
const fieldGroups = [
  { label: "画布尺寸", fields: fields.slice(0, 2) },
  { label: "时间与帧率", fields: fields.slice(2) },
];

/** The version key discards drafts when a different source/document becomes current. */
export function ProjectSettingsPanel(props: {
  settings: Settings;
  defaultSettings?: Settings;
  contextKey: string;
  locked: boolean;
  commit(settings: Settings): Promise<void>;
}) {
  return <SettingsForm key={props.contextKey} {...props} />;
}

function SettingsForm({ settings, defaultSettings, locked, commit }: {
  settings: Settings;
  defaultSettings?: Settings;
  locked: boolean;
  commit(settings: Settings): Promise<void>;
}) {
  const { text } = useStudioI18n();
  const original = () => Object.fromEntries(fields.map(([key]) => [key, String(settings[key])])) as Record<keyof Settings, string>;
  const [draft, setDraft] = useState(original);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const gate = useRef(false);
  const dirty = fields.some(([key]) => draft[key] !== String(settings[key]));
  const submit = (next: Settings) => {
    if (locked || gate.current) return;
    gate.current = true; setPending(true); setError("");
    void commit(next).catch(cause => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => {
      gate.current = false; setPending(false);
    });
  };
  const canReset = defaultSettings && fields.some(([key]) => settings[key] !== defaultSettings[key]);
  const cancel = () => { setDraft(original()); setError(""); };
  return <InspectorSection className="studio-project-settings" title={text("工程设置")}>

    <p className="studio-field-description">{text("动画时间以秒为准，调整 FPS 不改变时长或关键帧时间。")}</p>
    <form onKeyDown={event => {
      if (event.key === "Escape" && !pending) { event.preventDefault(); event.stopPropagation(); cancel(); }
    }} onSubmit={event => {
      event.preventDefault();
      if (locked || gate.current || !dirty) return;
      const next = { ...settings };
      for (const [key, label] of fields) {
        const value = Number(draft[key]);
        if (!draft[key].trim() || !Number.isFinite(value) || value <= 0 || ((key === "width" || key === "height") && !Number.isSafeInteger(value))) {
          setError(text("{0}必须是有效正数，画面尺寸须为整数。", [text(label)]));
          return;
        }
        next[key] = value;
      }
      submit(next);
    }}>
      <fieldset disabled={locked || pending}>
        {fieldGroups.map(group => <div className="studio-settings-subgroup" key={group.label}>
          <h3>{text(group.label)}</h3><div className="studio-settings-grid">
        {group.fields.map(([key, label]) => <label key={key} className="studio-settings-field">
          <span>{text(label)}</span>
          <Input data-telemetry-id="project.settings.value" aria-label={text(label)} inputMode={key === "width" || key === "height" ? "numeric" : "decimal"}
            value={draft[key]} onChange={event => { setDraft(current => ({ ...current, [key]: event.target.value })); setError(""); }} />
        </label>)}</div></div>)}
        <div className="studio-settings-actions">
          <Button data-telemetry-id="components.history.project-settings-panel.button.001" type="submit" disabled={!dirty}>{text(pending ? "正在应用设置…" : "应用设置")}</Button>
          <Button data-telemetry-id="components.history.project-settings-panel.button.002" type="button" variant="outline" disabled={!dirty} onClick={cancel}>{text("取消")}</Button>
          {defaultSettings && <Button data-telemetry-id="components.history.project-settings-panel.button.003" type="button" variant="outline" disabled={!canReset}
            onClick={() => submit({ ...settings, ...Object.fromEntries(fields.map(([key]) => [key, defaultSettings[key]])) })}>
            {text("重置尺寸、时长与 FPS")}
          </Button>}
        </div>
      </fieldset>
    </form>
    {error && <p role="alert" className="studio-field-error">{text(error)}</p>}
  </InspectorSection>;
}
