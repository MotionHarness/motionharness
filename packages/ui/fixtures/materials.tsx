import {useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent} from 'react';
import {Hand, Maximize, RotateCcw, Save, UserRound} from 'lucide-react';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import {ActionBar} from '@motionharness/ui/action-bar';
import {Button} from '@motionharness/ui/button';
import {Annotation, ConnectorLine, CornerFrame} from '@motionharness/ui/decoration';
import {Fader} from '@motionharness/ui/fader';
import {FieldGroup} from '@motionharness/ui/field';
import {GlassToolbar} from '@motionharness/ui/glass';
import {RangeInput} from '@motionharness/ui/slider';
import {Separator} from '@motionharness/ui/separator';
import {AgentInput, type PendingAnchor} from '../../studio/src/components/agent/AgentInput';
import {MarkerCard, markerTone} from '@motionharness/ui/marker';
import {NotesPanel} from '../../studio/src/components/notes/NotesPanel';
import {StudioChrome} from '../../studio/src/lib/theme';
import type {MarkerSelection} from '../../studio/src/studio/session';
import {CommunityProvider, SubmissionFields, SubmissionTarget, type SubmissionMetadata} from '../../studio/src/template-community';
import '../../studio/dist/studio.css';
import '../../studio/dist/template-community.css';
import './materials.css';

const originalDraft: SubmissionMetadata = {
  title: '双卡片展开',
  description: '可替换封面图与标题的卡片动效',
  attribution: '',
  license: 'MIT',
};

function SubmissionPanel() {
  const [draft, setDraft] = useState(originalDraft);
  const [saved, setSaved] = useState(originalDraft);
  const [target, setTarget] = useState('');
  const modified = Object.keys(draft).some(key => draft[key as keyof SubmissionMetadata] !== saved[key as keyof SubmissionMetadata]);
  return <CommunityProvider locale="zh-CN" siteOrigin={location.origin}>
    <CornerFrame asChild tone="neutral" surface><section className="material-submission" aria-labelledby="material-submission-title">
      <h3 id="material-submission-title">投稿资料</h3>
      <FieldGroup asChild variant="inset"><form className="hub-form" onSubmit={event => { event.preventDefault(); setSaved(draft); }}>
        <SubmissionFields value={draft} onChange={(field, value) => setDraft(current => ({...current, [field]: value}))}/>
        <SubmissionTarget target={target} options={[]} onChange={setTarget}/>
        <ActionBar><Button type="submit" variant="secondary" disabled={!modified}><Save/>保存投稿资料</Button></ActionBar>
      </form></FieldGroup>
    </section></CornerFrame>
  </CommunityProvider>;
}

const markerColor = markerTone('#ff8a00');
const agentColor = markerTone('#169cff');

const sampleNotes: ListedTimeMarker[] = [
  {id: 'title', number: 1, label: '标题入场', notes: '让标题的入场再轻一点',
    timeSpace: 'project', start: 8.4, anchor: {x: 540, y: 320},
    color: '#ff8a00', origin: 'user', onResolve: 'delete', occurrences: [{start: 8.4, end: 8.4}], stale: false},
  {id: 'ending', number: 2, label: '结尾', notes: '把结尾停留再延长一点',
    timeSpace: 'project', start: 10.2,
    color: '#ff8a00', origin: 'user', onResolve: 'delete', occurrences: [{start: 10.2, end: 10.2}], stale: false},
];

function MarkerNoteExamples() {
  const [selected, setSelected] = useState<MarkerSelection[]>([{id: 'ending'}]);
  const [expanded, setExpanded] = useState<string>();
  const [creationColor, setCreationColor] = useState('#ff8a00');
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const target = heading.current;
    if (target && location.hash === `#${target.id}`) target.scrollIntoView();
  }, []);
  const select = (id: string, occurrenceTime?: number, toggle?: boolean) => {
    const entry = {id, occurrenceTime};
    setSelected(current => {
      if (!toggle) return [entry];
      if (current.some(marker => marker.id === id)) return current.filter(marker => marker.id !== id);
      return [...current, entry];
    });
  };
  return <StudioChrome className="material-note-examples">
    <section aria-labelledby="material-note-examples-title">
      <h2 ref={heading} id="material-note-examples-title">AI 标记面板</h2>
      <NotesPanel markers={sampleNotes} types={{}} selected={selected} expanded={expanded} setExpanded={setExpanded}
        locked revision={0} command={async () => {}} select={select} setSelected={setSelected}
        creationColor={creationColor} setCreationColor={setCreationColor}/>
    </section>
  </StudioChrome>;
}

export function Materials() {
  const [replay, setReplay] = useState(0);
  const [hand, setHand] = useState(false);
  const [selected, setSelected] = useState<number | undefined>(1);
  const [zoom, setZoom] = useState(100);
  const [offset, setOffset] = useState(0);
  const [note, setNote] = useState('让标题的入场再轻一点');
  const [pointing, setPointing] = useState(false);
  const [pending, setPending] = useState<PendingAnchor>();
  const [anchor, setAnchor] = useState({left: 46, top: 52});
  const [stageWidth, setStageWidth] = useState(0);
  const [connection, setConnection] = useState<{d: string; viewBox: string; gradientTransform: string}>();
  const stage = useRef<HTMLDivElement>(null);
  const canvasMark = useRef<HTMLButtonElement>(null);
  const laneMark = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const frame = stage.current;
    if (!frame) return;
    const measure = () => {
      const box = frame.getBoundingClientRect();
      setStageWidth(box.width);
      const a = canvasMark.current?.getBoundingClientRect();
      const b = laneMark.current?.getBoundingClientRect();
      if (!a || !b) { setConnection(undefined); return; }
      const x0 = a.left + a.width / 2 - box.left, y0 = a.bottom - box.top;
      const x1 = b.left + b.width / 2 - box.left, y1 = b.top - box.top;
      const middle = (y0 + y1) / 2;
      setConnection({
        d: `M${x0} ${y0}C${x0} ${middle} ${x1} ${middle} ${x1} ${y1}`,
        viewBox: `0 0 ${box.width} ${box.height}`,
        gradientTransform: `matrix(${x1-x0} ${y1-y0} ${y0-y1} ${x1-x0} ${x0} ${y0})`,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    measure();
    return () => observer.disconnect();
  }, [selected, anchor]);

  const markers = [
    {number: 1, left: anchor.left, top: anchor.top, at: 36, color: markerColor, note, agent: false, done: false},
    {number: 2, left: 74, top: 44, at: 70, color: agentColor, note: '已调整背景亮度', agent: true, done: true},
  ];
  const select = (number: number) => setSelected(current => current === number ? undefined : number);
  const place = (event: MouseEvent<HTMLDivElement>) => {
    if (!pointing) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setAnchor({
      left: (event.clientX - rect.left) / rect.width * 100,
      top: (event.clientY - rect.top) / rect.height * 100,
    });
    setSelected(1);
    setPointing(false);
  };

  return <div className="material-gallery">
    <header className="material-heading"><h2>玻璃、标记与角标</h2>
      <Button type="button" variant="outline" size="sm" onClick={() => setReplay(value => value + 1)}><RotateCcw/>重播光线</Button>
    </header>
    <div ref={stage} className="material-stage" data-testid="material-stage" style={{'--material-offset': `${offset}%`} as CSSProperties}>
      <div className="material-picture" data-mh-scene="" data-pointing={pointing || undefined} onClick={place}>
        <div className="material-picture-grid"/><div className="material-orb"/><div className="material-slabs"/>
        <div className="material-picture-title">Make<br/>it move<span>.</span></div>
      </div>
      <StudioChrome className="material-stage-ui" onKeyDown={event => { if (event.key === 'Escape') setPointing(false); }}>
        <Annotation className="material-scene-caption">1920 × 1080</Annotation>
        <GlassToolbar key={`toolbar-${replay}`} className="material-toolbar" aria-label="毛玻璃预览工具栏">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="手形工具" aria-pressed={hand} onClick={() => setHand(value => !value)}><Hand/></Button>
          <Separator orientation="vertical"/>
          <Fader aria-label="毛玻璃工具栏缩放" min={50} max={250} step={10} value={[zoom]} onValueChange={([value]) => setZoom(value)} density="compact" readout={`${zoom}%`}/>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="适合示例画面" onClick={() => setZoom(100)}><Maximize/></Button>
        </GlassToolbar>
        {markers.map(marker => <button key={marker.number} type="button" data-marker-anchor="canvas" className="studio-canvas-marker material-canvas-marker"
          ref={selected === marker.number ? canvasMark : undefined} aria-label={`画布标记 ${marker.number}`}
          aria-pressed={selected === marker.number} style={{left: `${marker.left}%`, top: `${marker.top}%`}} onClick={() => select(marker.number)}>
          <MarkerCard number={marker.number} color={marker.color} note={marker.note} agent={marker.agent} done={marker.done}
            room={{left: stageWidth * marker.left / 100, right: stageWidth * (100 - marker.left) / 100}}/>
        </button>)}
        {selected && connection && <ConnectorLine key={`line-${replay}`} className="material-connector" preserveAspectRatio="none" {...connection}/>}
        <div className="material-track">
          <span>00:00</span>
          <div className="material-track-rail">
            {markers.map(marker => <button key={marker.number} type="button" data-marker-anchor="lane" className="studio-time-marker"
              ref={selected === marker.number ? laneMark : undefined} aria-label={`时间线标记 ${marker.number}`}
              aria-pressed={selected === marker.number} style={{left: `${marker.at}%`}} onClick={() => select(marker.number)}>
              <MarkerCard size="lane" number={marker.number} color={marker.color} note={marker.note} agent={marker.agent} done={marker.done}/>
            </button>)}
          </div>
          <span>00:12</span>
        </div>
        <div className="material-agent-row">
          <AgentInput locked={false} pointing={pointing} onPointingChange={setPointing} pending={pending}
            onCancelPending={() => setPending(undefined)}
            onActivate={() => setPending({time: 8.4, number: 1, color: markerColor})}
            upcoming={{number: 1, color: markerColor}} timeLabel="00:08.4"
            submit={async value => { setNote(value.notes); setPending(undefined); setSelected(1); }}/>
        </div>
      </StudioChrome>
    </div>
    <label className="material-background-control"><span>移动背景，查看毛玻璃效果</span><RangeInput aria-label="玻璃示例背景位置" min={-45} max={45} value={offset} onChange={event => setOffset(Number(event.target.value))}/></label>
    <div className="material-specimens">
      <section><h3>橙色角标</h3><div className="material-corner-samples">
        <CornerFrame asChild active><Button type="button" variant="ghost"><UserRound/>账户</Button></CornerFrame>
      </div><p>用于需要强调的入口。</p></section>
      <section><h3>细线与流动光点</h3><div className="material-line-sample"><ConnectorLine key={replay} viewBox="0 0 400 66" preserveAspectRatio="none"
        d="M16 14C150 14 230 52 384 52" gradientTransform="matrix(368 38 -38 368 16 14)"/><span>画面标记</span><span>时间线</span></div></section>
    </div>
    <MarkerNoteExamples/>
    <section className="material-submission-example" aria-labelledby="material-neutral-corners">
      <h2 id="material-neutral-corners">灰色角标面板</h2>
      <SubmissionPanel/>
    </section>
  </div>;
}
