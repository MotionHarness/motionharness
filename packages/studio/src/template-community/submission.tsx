import {useCommunity} from './context.js';
import {type SubmissionState} from './model.js';
import {stateMessages} from './shared.js';

export type SubmissionMetadata = {
  title: string;
  description: string;
  license: string;
  attribution: string;
  externalSourceUrl?: string | null;
};
export type SubmissionField = keyof SubmissionMetadata;

export function normalizeSubmissionMetadata(value: SubmissionMetadata) {
  return {
    title: value.title.trim(), description: value.description.trim(),
    license: value.license.trim(), attribution: value.attribution.trim(),
    externalSourceUrl: value.externalSourceUrl?.trim() || null,
  };
}

/** Report whether the user can continue; service validation remains authoritative. */
export function submissionMetadataReady(value: SubmissionMetadata): boolean {
  const {title, description, license, attribution, externalSourceUrl} = normalizeSubmissionMetadata(value);
  return !!title && title.length <= 160 && !/[\u0000-\u001f\u007f-\u009f]/.test(title)
    && !!license && license.length <= 100 && description.length <= 4000 && attribution.length <= 1000
    && (!externalSourceUrl || externalSourceUrl.length <= 2048);
}

export function SubmissionFields({value, onChange, disabled, externalSourceLinksAllowed, authorName}: {
  value: SubmissionMetadata;
  onChange: (field: SubmissionField, value: string) => void;
  disabled?: boolean;
  externalSourceLinksAllowed: boolean;
  authorName?: string | null;
}) {
  const {t} = useCommunity();
  return <>
    <label>{t('模板标题')}<input data-telemetry-id="studio.community.submission.title" value={value.title} maxLength={160} required disabled={disabled} onChange={event => onChange('title', event.target.value)}/></label>
    <label>{t('模板描述')}<textarea data-telemetry-id="studio.community.submission.description" value={value.description} maxLength={4000} rows={5} disabled={disabled} onChange={event => onChange('description', event.target.value)}/></label>
    {authorName && <p className="hub-author">{t('作者署名')} <strong>{authorName}</strong></p>}
    <div className="hub-form-columns">
      <label>{t('许可')}<input data-telemetry-id="studio.community.submission.license" value={value.license} maxLength={100} required disabled={disabled} placeholder={t('例如：CC BY 4.0')} onChange={event => onChange('license', event.target.value)}/></label>
      <label>{t(authorName === undefined ? '署名' : '素材署名（选填）')}<input data-telemetry-id="studio.community.submission.attribution" value={value.attribution} maxLength={1000} disabled={disabled} placeholder={t(authorName === undefined ? '作者及素材来源' : '素材权利人或来源')} onChange={event => onChange('attribution', event.target.value)}/></label>
    </div>
    {(externalSourceLinksAllowed || value.externalSourceUrl) && <label>{t('外部来源链接（选填）')}<input
      data-telemetry-id="studio.community.submission.external-source" type="url" value={value.externalSourceUrl ?? ''} maxLength={2048}
      disabled={disabled || !externalSourceLinksAllowed} placeholder="https://github.com/…" onChange={event => onChange('externalSourceUrl', event.target.value)}/></label>}
    {!externalSourceLinksAllowed && value.externalSourceUrl && <div><button className="hub-button" type="button" data-telemetry-id="studio.community.submission.clear-external-source"
      disabled={disabled} onClick={() => onChange('externalSourceUrl', '')}>{t('清除此草稿的外链')}</button></div>}
  </>;
}

export type SubmissionTargetOption = {templateId: string; title: string; version?: number};
export function submissionTargets(items: readonly {templateId: string; title: string; versionNumber: number}[]): Required<SubmissionTargetOption>[] {
  const newest = new Map<string, Required<SubmissionTargetOption>>();
  for (const {templateId, title, versionNumber} of items) {
    if ((newest.get(templateId)?.version ?? -Infinity) < versionNumber) newest.set(templateId, {templateId, title, version: versionNumber});
  }
  return [...newest.values()];
}

export function SubmissionTarget({target, options, onChange, disabled, unconfirmed}: {
  target: string;
  options: readonly SubmissionTargetOption[];
  onChange: (target: string) => void;
  disabled?: boolean;
  unconfirmed?: boolean;
}) {
  const {t} = useCommunity();
  return <label>{t('投稿方式')}<select data-telemetry-id="studio.community.submission.target" value={target} disabled={disabled} onChange={event => onChange(event.target.value)}>
    <option value="">{t('创建新模板')}</option>
    {target && (unconfirmed || !options.some(item => item.templateId === target)) && <option value={target} disabled>{t('草稿所选模板（尚未确认）')}</option>}
    {options.filter(item => !unconfirmed || item.templateId !== target).map(item => <option key={item.templateId} value={item.templateId}>{t('新版本')} · {item.title}</option>)}
  </select></label>;
}

export function SubmissionStatus({state}: {state: SubmissionState}) {
  const {t} = useCommunity();
  return <span className="hub-status" data-state={state}>{t(stateMessages[state])}</span>;
}
