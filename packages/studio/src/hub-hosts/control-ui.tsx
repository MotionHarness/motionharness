import {Component,type ReactNode} from 'react';
import type {ParameterSchema} from '@motionharness/sdk';
import {BoundParameterField} from '../template-controls.js';

export class HostErrorBoundary extends Component<
  {children: ReactNode; failed(message: string): void; fallback(error: string): ReactNode},
  {error: string | null}
> {
  state: {error: string | null} = {error: null};
  static getDerivedStateFromError(error: unknown) {
    return {error: error instanceof Error ? error.message : String(error)};
  }
  componentDidCatch(error: Error) {
    this.props.failed(error.message);
  }
  render() {
    return this.state.error !== null ? this.props.fallback(this.state.error) : this.props.children;
  }
}

export function createBoundFieldRenderer(options: {
  testIdPrefix: string;
  buildId: string;
  revision: number;
  time: number;
  density?: 'compact' | 'comfortable';
  isDisabled(readonly: boolean, field: ParameterSchema): boolean;
  canReset(disabled: boolean): boolean;
  reset(targets: {instanceId: string; parameter: string}[]): Promise<void>;
}) {
  return (
    reference: {$instance: string},
    parameter: string,
    field: ParameterSchema,
    value: unknown,
    readonly: boolean,
    onChange: (next: never) => Promise<void>,
    targets: {instanceId: string; parameter: string}[],
  ) => {
    const disabled = options.isDisabled(readonly, field);
    return <BoundParameterField
      key={`${reference.$instance}:${parameter}`}
      testId={`${options.testIdPrefix}${reference.$instance}-${parameter}`}
      parameter={field}
      value={value}
      density={options.density}
      contextKey={[options.buildId, options.revision, options.time, reference.$instance, parameter].join(':')}
      disabled={disabled}
      onCommit={next => onChange(next as never)}
      onReset={options.canReset(disabled) ? () => options.reset(targets) : undefined}
    />;
  };
}
