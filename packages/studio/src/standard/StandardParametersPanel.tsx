import { memo, useMemo, useRef, useState } from 'react';
import type { ParameterSchema, TableCell } from '@motionharness/sdk';
import type { StandardParameter, StandardValues } from '@motionharness/sdk/standard';
import { RotateCcw } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { CornerFrame } from '@motionharness/ui/decoration';
import { FieldGroup } from '@motionharness/ui/field';
import { PanelSection } from '@motionharness/ui/panel-section';
import { BoundParameterField } from '../components/parameters/BoundParameterField.js';
import { TableEditor } from '../components/parameters/TableEditor.js';
import { useStudioI18n } from '../lib/i18n.js';
import {
  groupStandardParameters,
  plainRowsToTableRows,
  standardParameterToSchema,
  type StandardTableChange,
} from './standard-parameters.js';

export interface StandardParametersPanelProps {
  parameters: Readonly<Record<string, StandardParameter>>;
  values?: StandardValues;
  buildId: string;
  generation: string;
  revision: number;
  disabled: boolean;
  onStart?(): void;
  onPreview(parameter: string, value: unknown | undefined): void;
  onCommit(parameter: string, value: unknown): Promise<void>;
  onCommitTable(parameter: string, change: StandardTableChange): Promise<void>;
  onReset(parameter: string): Promise<void>;
}

const StandardTableField = memo(function StandardTableField({
  name,
  schema,
  rows,
  contextKey,
  disabled,
  onStart,
  onCommitTable,
  onReset,
}: {
  name: string;
  schema: ParameterSchema;
  rows: readonly Record<string, TableCell>[];
  contextKey: string;
  disabled: boolean;
  onStart?(): void;
  onCommitTable(parameter: string, change: StandardTableChange): Promise<void>;
  onReset(parameter: string): Promise<void>;
}) {
  const { text } = useStudioI18n();
  const [resetToken, setResetToken] = useState(0);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string>();
  const resettingRef = useRef(false);
  const identity = schema.identity ?? '';
  const tableRows = useMemo(() => plainRowsToTableRows(rows, identity), [rows, identity]);
  const displayLabel = schema.label;
  const handleReset = async () => {
    if (disabled || resettingRef.current) return;
    resettingRef.current = true;
    setResetting(true);
    setResetError(undefined);
    setResetToken(value => value + 1);
    onStart?.();
    try {
      await onReset(name);
    } catch (cause) {
      setResetError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      resettingRef.current = false;
      setResetting(false);
    }
  };
  return (
    <div className="studio-standard-table-field" data-testid={`field-${name}`}>
      <Button
        data-telemetry-id="standard.parameters.table.reset"
        className="studio-standard-table-reset"
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={text('重置{0}', [displayLabel])}
        title={text('恢复当前源码默认值')}
        disabled={disabled || resetting}
        onPointerDown={event => event.preventDefault()}
        onClick={() => void handleReset()}
      >
        <RotateCcw size={13} />
      </Button>
      <TableEditor
        parameter={schema}
        rows={tableRows}
        contextKey={`${contextKey}:${resetToken}`}
        locked={disabled || resetting}
        commit={async change => {
          onStart?.();
          await onCommitTable(name, change);
        }}
      />
      {resetError && (
        <p role="alert" className="studio-field-error">
          {text(resetError)}
        </p>
      )}
    </div>
  );
});

export function StandardParametersPanel({
  parameters,
  values,
  buildId,
  generation,
  revision,
  disabled,
  onStart,
  onPreview,
  onCommit,
  onCommitTable,
  onReset,
}: StandardParametersPanelProps) {
  const { text } = useStudioI18n();
  const [collapsed, setCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  const groups = useMemo(() => groupStandardParameters(parameters), [parameters]);
  const schemas = useMemo(
    () => Object.fromEntries(Object.entries(parameters).map(([key, parameter]) => [key, standardParameterToSchema(key, parameter)])),
    [parameters],
  );
  if (!groups.length) return null;
  const hasNamedGroups = groups.some(group => group.title !== undefined);
  const renderEntry = (key: string, parameter: StandardParameter) => {
    const schema = schemas[key];
    const committedValue = values?.[key] ?? parameter.default;
    const contextKey = JSON.stringify([buildId, generation, key, parameter.kind === 'table' ? revision : committedValue]);
    if (parameter.kind === 'table') {
      const rows = Array.isArray(committedValue) ? committedValue : parameter.default;
      return (
        <StandardTableField
          key={key}
          name={key}
          schema={schema}
          rows={rows}
          contextKey={contextKey}
          disabled={disabled}
          onStart={onStart}
          onCommitTable={onCommitTable}
          onReset={onReset}
        />
      );
    }
    return (
      <BoundParameterField
        key={key}
        testId={`field-${key}`}
        parameterName={key}
        parameter={schema}
        unit={parameter.kind === 'number' ? parameter.unit : undefined}
        value={committedValue}
        contextKey={contextKey}
        disabled={disabled}
        onStart={onStart}
        onPreview={next => onPreview(key, next)}
        onCommit={next => onCommit(key, next)}
        onReset={() => onReset(key)}
      />
    );
  };
  return (
    <FieldGroup asChild variant="inset">
      <aside className="studio-standard-parameters studio-parameter-panel" aria-label={text('场景参数')}>
        <fieldset disabled={disabled} className="studio-standard-parameters-fieldset">
          {!hasNamedGroups ? (
            <CornerFrame asChild tone="neutral" surface>
              <section className="studio-standard-parameter-card" data-standard-parameter-group="default">
                <div className="studio-standard-parameter-fields">
                  {groups[0].entries.map(({ key, parameter }) => renderEntry(key, parameter))}
                </div>
              </section>
            </CornerFrame>
          ) : (
            groups.map(group => (
              <CornerFrame key={group.id} asChild tone="neutral" surface>
                <PanelSection
                  className="studio-parameter-section studio-standard-parameter-section"
                  data-standard-parameter-group={group.title ?? 'default'}
                  title={group.title ?? text('常规')}
                  open={collapsed[group.id] !== true}
                  onOpenChange={open => setCollapsed(current => ({ ...current, [group.id]: !open }))}
                >
                  <div className="studio-standard-parameter-fields">
                    {group.entries.map(({ key, parameter }) => renderEntry(key, parameter))}
                  </div>
                </PanelSection>
              </CornerFrame>
            ))
          )}
        </fieldset>
      </aside>
    </FieldGroup>
  );
}
