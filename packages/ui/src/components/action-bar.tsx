import type {ComponentProps} from 'react';
/** Shared action spacing and wrapping; the host owns save/delete behavior. */
export function ActionBar(props:ComponentProps<'footer'>){return <footer {...props} data-slot="action-bar"/>;}
