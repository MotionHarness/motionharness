import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStudioI18n } from '../lib/i18n.js';

/** Native overflow scrollbar for the virtualized timeline lanes. */
export function TimelineScrollbar({ width, contentWidth, scroll, locked, nativeCommit=false, onScrollOffset }: {
  width: number;
  contentWidth: number;
  scroll: number;
  locked: boolean;
  nativeCommit?:boolean;
  onScrollOffset(offset: number,readNative?:()=>number): void;
}) {
  const { text } = useStudioI18n();
  const element = useRef<HTMLDivElement>(null);
  const previousScroll = useRef(scroll);
  const nativePending=useRef(false),dimensions=useRef({width,contentWidth});
  const [scrolling, setScrolling] = useState(false);
  const overflow = contentWidth > width + 1;
  useLayoutEffect(() => {
    const node = element.current;
    const resized=dimensions.current.width!==width||dimensions.current.contentWidth!==contentWidth;
    dimensions.current={width,contentWidth};
    // The compositor may already be ahead of a React commit. Acknowledge
    // native positions without writing an older value back into the thumb.
    if(node&&nativePending.current&&nativeCommit&&!locked&&!resized){if(Math.abs(node.scrollLeft-scroll)<=.5)nativePending.current=false;return;}
    nativePending.current=false;
    if (node && Math.abs(node.scrollLeft - scroll) > .5) node.scrollLeft = scroll;
  }, [scroll, width, contentWidth, overflow,locked,nativeCommit]);
  useEffect(() => {
    if (previousScroll.current === scroll) return;
    previousScroll.current = scroll;
    setScrolling(true);
    const timer = setTimeout(() => setScrolling(false), 700);
    return () => clearTimeout(timer);
  }, [scroll]);
  if (!overflow) return null;
  return <div ref={element} className="studio-timeline-scrollbar" role="region"
    aria-label={text('时间轴横向滚动')} tabIndex={locked ? -1 : 0}
    data-scrolling={scrolling || undefined} data-locked={locked || undefined}
    onKeyDown={event => {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) event.stopPropagation();
    }}
    onScroll={event => {
      if (locked) { event.currentTarget.scrollLeft = scroll; return; }
      if (Math.abs(event.currentTarget.scrollLeft - scroll) > .5){const node=event.currentTarget;nativePending.current=true;onScrollOffset(node.scrollLeft,()=>node.scrollLeft);}
    }}>
    <div aria-hidden="true" style={{ width: contentWidth, height: 1, pointerEvents: 'none' }} />
  </div>;
}
