import type { InstanceReference } from './authoring-types.js';
import {createElement, useState, type ReactElement, type ComponentPropsWithoutRef, type ReactNode, type ToggleEvent, type ChangeEvent} from 'react';

/** Layout for author-defined controls; the host supplies its current theme. */
export function ControlPanel(props: ComponentPropsWithoutRef<'div'>): ReactElement {
  return createElement('div', {...props, 'data-mh-control-panel': ''});
}
export interface ControlProTarget { label: string; reference: InstanceReference; parameter?: string }
export type ControlGroupProps = Omit<ComponentPropsWithoutRef<'details'>, 'children'> & {
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  defaultOpen?: boolean;
  proTargets?: readonly ControlProTarget[];
  onOpenPro?(reference: InstanceReference, parameter?: string): Promise<void>;
};
/** Native details/summary semantics, with expansion retained across parameter edits. */
export function ControlGroup({label, description, children, defaultOpen = true, open, onToggle, proTargets = [], onOpenPro, ...props}: ControlGroupProps): ReactElement {
  const [expanded, setExpanded] = useState(defaultOpen);
  const [navigating, setNavigating] = useState(false), [error, setError] = useState('');
  const navigate = async (target: ControlProTarget) => {
    if (!onOpenPro || navigating) return;
    setNavigating(true);setError('');
    try {await onOpenPro(target.reference, target.parameter);}
    catch (cause) {setExpanded(true);setError(cause instanceof Error ? cause.message : String(cause));}
    finally {setNavigating(false);}
  };
  const link = !onOpenPro || !proTargets.length ? null : proTargets.length === 1
    ? createElement('button', {type: 'button', 'data-mh-pro-link': '', 'aria-label': `PRO ↗ · ${proTargets[0].label}`, disabled: navigating,
        onPointerDown: event => event.preventDefault(),
        onClick: event => {event.preventDefault();event.stopPropagation();void navigate(proTargets[0]);},
      }, 'PRO ↗')
    : createElement('select', {'data-mh-pro-link': '', 'aria-label': `PRO ↗ · ${typeof label === 'string' ? label : ''}`, value: '', disabled: navigating,
        onClick: event => event.stopPropagation(),
        onChange: (event: ChangeEvent<HTMLSelectElement>) => {event.stopPropagation();const target=proTargets[Number(event.currentTarget.value)];if(target)void navigate(target);},
      }, createElement('option', {value: '', disabled: true}, 'PRO ↗'),
      proTargets.map((target,index)=>createElement('option',{key: index,value: index},target.label)));

  return createElement('details', {...props, 'data-mh-control-group': '', open: open ?? expanded,
    onToggle: (event: ToggleEvent<HTMLDetailsElement>) => {setExpanded(event.currentTarget.open);onToggle?.(event);},
  }, createElement('summary', null, createElement('span', null, label), link,
    // The native summary owns activation and keyboard focus. Reuse the host's
    // shared button skin without adding a private UI dependency to the SDK.
    createElement('span', {'data-mh-control-toggle':'', 'data-mh-button':'', 'data-variant':'outline', 'data-size':'icon', 'aria-hidden':true}, (open ?? expanded) ? '−' : '+')),
  createElement('div', {'data-mh-control-group-content': ''},
    error && createElement('p', {role: 'alert'}, error),
    description && createElement('p', {'data-mh-control-description': ''}, description), children));
}
