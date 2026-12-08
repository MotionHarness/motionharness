import type {ReactNode} from 'react';
import {Button} from '@motionharness/ui/button';
import {shouldHandleClientNavigation} from './navigation.js';

type NavigationItem = {
  id: string;
  content: ReactNode;
  telemetryId?: string;
} & ({href: string; select?: never} | {href?: never; select(): void});

export function CommunityNavigation({label, current, items, className, onNavigate}: {
  label: string;
  current: string;
  items: readonly NavigationItem[];
  className?: string;
  onNavigate?: (href: string) => boolean | void;
}) {
  return <nav className={['hub-navigation', className].filter(Boolean).join(' ')} aria-label={label}>
    {items.map(item => {
      const selected = item.id === current ? 'page' : undefined;
      return item.href === undefined
        ? <Button key={item.id} type="button" variant="ghost" aria-current={selected} data-telemetry-id={item.telemetryId} onClick={item.select}>{item.content}</Button>
        : <Button key={item.id} variant="ghost" data-telemetry-id={item.telemetryId} asChild>
          <a href={item.href} aria-current={selected} data-telemetry-id={item.telemetryId} onClick={onNavigate ? event => {
            if (!shouldHandleClientNavigation(event)) return;
            if (onNavigate(item.href) !== false) event.preventDefault();
          } : undefined}>{item.content}</a>
        </Button>;
    })}
  </nav>;
}
