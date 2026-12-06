import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@motionharness/ui/tooltip';
import {useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {autoUpdate, computePosition, flip, shift, size} from '@floating-ui/dom';
import {Check, ChevronDown, ShieldAlert} from 'lucide-react';
import {Input} from '@motionharness/ui/input';
import {PanelSection} from '@motionharness/ui/panel-section';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@motionharness/ui/select';
import {Textarea} from '@motionharness/ui/textarea';
import {useCommunity} from './context.js';
import {type SubmissionState} from './model.js';
import {stateMessages} from './shared.js';
import {MAX_TEMPLATE_STYLES, TEMPLATE_PURPOSES, TEMPLATE_STYLES, isTemplatePurpose, isTemplateStyle, type TemplatePurpose, type TemplateStyle} from './taxonomy.js';

export type SubmissionMetadata = {
  title: string;
  description: string;
  license: string;
  attribution: string;
  /** What the template is for; the author picks one before submitting. */
  purpose?: TemplatePurpose | null;
  /** What it looks like: one to three. */
  styles?: TemplateStyle[];
};
export type SubmissionField = keyof SubmissionMetadata;
export const DEFAULT_SUBMISSION_LICENSE = 'MIT';

export function normalizeSubmissionMetadata(value: SubmissionMetadata) {
  return {
    title: value.title.trim(), description: value.description.trim(),
    license: value.license?.trim() || DEFAULT_SUBMISSION_LICENSE, attribution: value.attribution.trim(),
    purpose: value.purpose ?? null, styles: value.styles ?? [],
  };
}

/** Report whether the user can continue; service validation remains authoritative. */
export function submissionMetadataReady(value: SubmissionMetadata): boolean {
  const {title, description, license, attribution, purpose, styles} = normalizeSubmissionMetadata(value);
  return isTemplatePurpose(purpose) && styles.length >= 1 && styles.length <= MAX_TEMPLATE_STYLES && styles.every(isTemplateStyle) && new Set(styles).size === styles.length
    && !!title && title.length <= 160 && !/[\u0000-\u001f\u007f-\u009f]/.test(title)
    && license.length <= 100 && description.length <= 4000 && attribution.length <= 1000;
}

export function SubmissionPreparation({actions}: {actions?: (prompt: string) => ReactNode} = {}) {
  const {t} = useCommunity();
  const heading = useId();
  const content = useId();
  const promptHeading = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const promptLabel = t('Agent 整理提示词（提示词仅供预览，请点击开始整理按钮）');
  const prompt = [
    t('请在 MotionHarness 指定的工程中整理，改动会直接保存在该工程。'),
    t('检查代码、配置、示例数据、文件名、素材画面和元数据。移除个人信息、私密素材、本机路径、私有链接、密钥和访问令牌。必须保留的字段用虚构示例替换，汇报时请省略原始敏感值。'),
    t('整理模板代码，合并重复的逻辑和重复计算，优先复用已有函数。只做局部整理，保留现有工程结构、接口、参数和播放效果。若需要大范围重构，把建议留给我决定。'),
    t('整理素材引用，确认没有被引用后再移除多余文件。优先无损压缩。会改变素材尺寸、画质或声音的调整，请说明影响并等我确认。'),
    t('核对画面、声音和素材引用，说明需要我复核的地方，然后完成这条 AI 标记。'),
  ].join('\n\n');

  useLayoutEffect(() => {
    const anchor = trigger.current;
    const panel = preview.current;
    if (!expanded || !anchor || !panel) return;
    let active = true;
    panel.style.visibility = 'hidden';
    panel.style.removeProperty('--hub-prompt-available-height');
    const stop = autoUpdate(anchor, panel, () => {
      panel.style.width = `${anchor.getBoundingClientRect().width}px`;
      const boundary = {padding: 12};
      void computePosition(anchor, panel, {
        strategy: 'fixed',
        placement: 'top-start',
        middleware: [
          flip(boundary),
          shift(boundary),
          size({...boundary, apply({availableHeight}) {
            if (active) panel.style.setProperty('--hub-prompt-available-height', `${Math.max(0, availableHeight)}px`);
          }}),
        ],
      }).then(({x, y}) => {
        if (active) Object.assign(panel.style, {left: `${x}px`, top: `${y}px`, visibility: ''});
      });
    });
    return () => {
      active = false;
      stop();
    };
  }, [expanded]);

  return <section className="hub-submission-preparation" aria-labelledby={heading}>
    <header className="hub-preparation-header">
      <h2 id={heading}>{t('投稿前整理')}</h2>
      <p className="hub-muted">{t('整理会直接修改当前工程。')}</p>
    </header>
    <p className="hub-preparation-warning"><ShieldAlert size={17} aria-hidden="true"/>
      <span>{t('模板投稿后，其他用户可自由下载完整工程，所以我们建议您进行以下的模板整理流程，使用Agent移除模板内可能存在的个人信息、密钥和私密素材，并整理模板相关代码，提高模板运行效率')}</span>
    </p>
    <div className="hub-prompt-preview"
      onPointerEnter={event => { if (event.pointerType === 'mouse') setExpanded(true); }}
      onPointerLeave={event => { if (event.pointerType === 'mouse') setExpanded(false); }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && expanded) {
          event.preventDefault();
          trigger.current?.focus();
          setExpanded(false);
        }
      }}
      onCopy={event => event.preventDefault()}
      onContextMenu={event => event.preventDefault()}>
      <button data-telemetry-id="studio.community.submission.preview-preparation" ref={trigger} className="hub-prompt-trigger" type="button" aria-expanded={expanded} aria-controls={content}
        aria-label={t('预览 Agent 整理提示词')} onFocus={() => setExpanded(true)} onClick={() => setExpanded(true)}>
        <span className="hub-prompt-label">{promptLabel}<ChevronDown size={14} aria-hidden="true"/></span>
        <span className="hub-prompt-excerpt" aria-hidden="true">{prompt}</span>
      </button>
      <div ref={preview} id={content} className="hub-prompt-content" role="region" aria-labelledby={promptHeading}
        tabIndex={expanded ? 0 : -1} hidden={!expanded}>
        <div className="hub-prompt-label" id={promptHeading}>{promptLabel}</div>
        <div className="hub-prompt-body">{prompt}</div>
      </div>
    </div>
    {actions?.(prompt)}
  </section>;
}

export function SubmissionFields({value, onChange, disabled, authorName, showAuthorNameHint}: {
  value: SubmissionMetadata;
  onChange: <Field extends SubmissionField>(field: Field, value: SubmissionMetadata[Field]) => void;
  disabled?: boolean;
  authorName?: string | null;
  showAuthorNameHint?: boolean;
}) {
  const {t} = useCommunity();
  const licenseHint = useId(), rightsHint = useId(), purposeId = useId();
  const license = value.license?.trim();
  const styles = value.styles ?? [];
  const stylesFull = styles.length >= MAX_TEMPLATE_STYLES;
  return <>
    <label>{t('模板标题')}<Input data-telemetry-id="studio.community.submission.title" value={value.title} maxLength={160} required disabled={disabled} onChange={event => onChange('title', event.target.value)}/></label>
    <label>{t('模板描述')}<Textarea data-telemetry-id="studio.community.submission.description" value={value.description} maxLength={4000} rows={4} disabled={disabled} onChange={event => onChange('description', event.target.value)}/></label>
    <div className="hub-purpose-field">
      <label htmlFor={purposeId}>{t('模板用途')}</label>
      <Select value={value.purpose ?? ''} required disabled={disabled}
        onValueChange={purpose => onChange('purpose', isTemplatePurpose(purpose) ? purpose : null)}>
        <SelectTrigger id={purposeId} data-telemetry-id="studio.community.submission.purpose">
          <SelectValue placeholder={t('请选择用途')}/>
        </SelectTrigger>
        <SelectContent className="hub-purpose-menu" position="popper" align="start" collisionPadding={12}>
          {TEMPLATE_PURPOSES.map(item => <SelectItem key={item.id} value={item.id} data-telemetry-id={`studio.community.submission.purpose.${item.id}`}>{t(item.label)}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    <fieldset className="hub-style-fields" disabled={disabled}>
      <legend>{t('模板风格')}<small>{t('选 1 到 3 个')}</small></legend>
      <div className="hub-style-options">
        {TEMPLATE_STYLES.map(item => {
          const checked = styles.includes(item.id);
          return <label key={item.id} className="hub-style-option">
            <input type="checkbox" data-telemetry-id="studio.community.submission.style" checked={checked} disabled={!checked && stylesFull}
              onChange={() => onChange('styles', checked ? styles.filter(style => style !== item.id) : [...styles, item.id])}/>
            <Check className="hub-style-check" size={12} strokeWidth={2.5} aria-hidden="true"/>
            {t(item.label)}
          </label>;
        })}
      </div>
    </fieldset>
    {(authorName || showAuthorNameHint) && <p className="hub-author">{t('作者署名')}{' '}
      {showAuthorNameHint ? <TooltipProvider delayDuration={300}><Tooltip>
        <TooltipTrigger asChild>
          <strong tabIndex={0}>{authorName ?? t(authorName === null ? '未设置' : '正在读取作者署名…')}</strong>
        </TooltipTrigger>
        <TooltipContent>{t('请在个人资料中修改')}</TooltipContent>
      </Tooltip></TooltipProvider> : <strong>{authorName}</strong>}
    </p>}
    <div className="hub-license">
      <PanelSection defaultOpen={false} title={<span className="hub-license-summary">
        <span>{t('许可')}</span><small>{license || t('默认 MIT')}</small>
      </span>}>
        <div className="hub-license">
          <label>{t('许可')}<Input data-telemetry-id="studio.community.submission.license" value={value.license ?? ''} maxLength={100} disabled={disabled}
            placeholder={DEFAULT_SUBMISSION_LICENSE} aria-describedby={licenseHint+' '+rightsHint} onChange={event => onChange('license', event.target.value)}/></label>
          <small id={licenseHint} className="hub-submission-note">{t('留空时默认使用')} {DEFAULT_SUBMISSION_LICENSE}</small>
        </div>
      </PanelSection>
      {(!license || license.toUpperCase() === DEFAULT_SUBMISSION_LICENSE) && <small className="hub-submission-note">
        {t('MIT 允许使用、修改、分发及商用。分发时须保留原版权与许可声明。')}{' '}
        <a href="https://opensource.org/license/mit" target="_blank" rel="noopener noreferrer">{t('MIT 全文')}</a>
      </small>}
      <small id={rightsHint} className="hub-submission-note">{t('请确认你有权按所选许可发布模板及其所含素材。如因授权问题引发争议，由投稿者负责。')}</small>
    </div>
  </>;
}

export type SubmissionTargetOption = {templateId: string; title: string; version?: number};
/** Templates that can take a new version: the newest title per template, without withdrawn templates. */
export function submissionTargets(items: readonly {templateId: string; title: string; versionNumber: number; templateVisibility?: string | null}[]): Required<SubmissionTargetOption>[] {
  const newest = new Map<string, Required<SubmissionTargetOption>>();
  const withdrawn = new Set(items.filter(item => item.templateVisibility === 'withdrawn').map(item => item.templateId));
  for (const {templateId, title, versionNumber} of items) {
    if (withdrawn.has(templateId)) continue;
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
  return <label>{t('投稿方式')}<select data-slot="native-select" data-telemetry-id="studio.community.submission.target" value={target} disabled={disabled} onChange={event => onChange(event.target.value)}>
    <option value="">{t('创建新模板')}</option>
    {target && (unconfirmed || !options.some(item => item.templateId === target)) && <option value={target} disabled>{t('草稿所选模板（尚未确认）')}</option>}
    {options.filter(item => !unconfirmed || item.templateId !== target).map(item => <option key={item.templateId} value={item.templateId}>{t('新版本')} · {item.title}</option>)}
  </select></label>;
}

export function SubmissionStatus({state}: {state: SubmissionState}) {
  const {t} = useCommunity();
  return <span className="hub-status" data-state={state}>{t(stateMessages[state])}</span>;
}
