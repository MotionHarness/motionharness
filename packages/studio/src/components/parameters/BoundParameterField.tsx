import {memo, useLayoutEffect, useMemo, useRef, useState, type ComponentProps} from 'react';
import {ParameterField} from './ParameterField.js';
import {createEditContext} from './edit-context.js';

const Field = memo(ParameterField);
type Props = Omit<ComponentProps<typeof ParameterField>, 'contextKey'> & {contextKey: string};
/** Keep native field displays stable without retaining an old edit time or port.
 * Active editors subscribe to identity changes; idle fields read it on interaction. */
export function BoundParameterField(props: Props) {
  const [context] = useState(() => createEditContext(props.contextKey));
  const callbacks = useRef(props);
  useLayoutEffect(() => {
    callbacks.current = props;
    context.publish(props.contextKey);
  });
  const events = useMemo(() => ({
    onCommit: (...args: Parameters<Props['onCommit']>) => callbacks.current.onCommit(...args),
    onReset: (...args: Parameters<NonNullable<Props['onReset']>>) => callbacks.current.onReset!(...args),
    onPreview: (...args: Parameters<NonNullable<Props['onPreview']>>) => callbacks.current.onPreview!(...args),
    onStart: () => callbacks.current.onStart!(),
    onKeyframe: () => callbacks.current.onKeyframe!(),
    onGeometrySettings: (...args: Parameters<NonNullable<Props['onGeometrySettings']>>) => callbacks.current.onGeometrySettings!(...args),
  }), []);
  return <Field {...props} contextKey={context} onCommit={events.onCommit}
      onReset={props.onReset ? events.onReset : undefined}
      onPreview={props.onPreview ? events.onPreview : undefined}
      onStart={props.onStart ? events.onStart : undefined}
      onKeyframe={props.onKeyframe ? events.onKeyframe : undefined}
      onGeometrySettings={props.onGeometrySettings ? events.onGeometrySettings : undefined}/>;
}
