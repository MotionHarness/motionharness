import { useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Input } from '@motionharness/ui/input';
import { Popover, PopoverTrigger, PopoverContent } from '@motionharness/ui/popover';
import { useStudioI18n } from '../../lib/i18n.js';
import { emptyLayerSearch, layerFilterCount, type LayerSearch, type LayerSearchFilter } from '../../studio/layer-search.js';

/** Popovers keep both narrow headers and layer rows at their ordinary height. */
export function LayerSearchTools({ search, properties = false }: { search: LayerSearch; properties?: boolean }) {
  const { text } = useStudioI18n(), { filter, setFilter, result, groups } = search;
  const [open, setOpen] = useState<'search' | 'filter'>();
  const update = <K extends keyof LayerSearchFilter>(key: K, value: LayerSearchFilter[K]) => setFilter(current => ({ ...current, [key]: value }));
  const count = layerFilterCount(filter);
  const footer = <footer><span role="status">{text('匹配 {0} 个图层', [result.count])}</span>
    <Button data-telemetry-id="layers.search.clear-all" variant="ghost" size="xs" disabled={!result.active} onClick={() => setFilter(emptyLayerSearch)}>{text('清除全部条件')}</Button></footer>;
  return <div className="studio-layer-search-tools" data-keyframe-interaction="" role="group" aria-label={text('图层查找')}>
    <Popover open={open === 'search'} onOpenChange={value => setOpen(value ? 'search' : undefined)}>
      <PopoverTrigger asChild><Button data-telemetry-id="layers.search.open" className="studio-layer-search-trigger" variant="ghost" size="icon-xs"
        aria-label={text('搜索图层')} data-active={Boolean(filter.query.trim()) || undefined}
        title={filter.query.trim() ? text('搜索：{0} · {1} 个匹配', [filter.query, result.count]) : text('搜索图层')}><Search/>{filter.query.trim() && <i/>}</Button></PopoverTrigger>
      <PopoverContent className="studio-layer-search-popover" data-keyframe-interaction="" align="start" collisionPadding={8} aria-label={text('搜索图层')}>
        <div className="studio-layer-search-input"><Input data-telemetry-id="layers.search" autoFocus aria-label={text(properties ? '搜索图层或属性' : '搜索图层名称')}
          placeholder={text(properties ? '名称、组件、ID 或属性' : '名称、组件或 ID')} value={filter.query}
          onChange={event => update('query', event.target.value)} onKeyDown={event => { if (event.key === 'Enter') setOpen(undefined); }}/>
          {filter.query && <Button data-telemetry-id="layers.search.clear" variant="ghost" size="icon-xs" aria-label={text('清除搜索')} title={text('清除搜索')} onClick={() => update('query', '')}><X/></Button>}</div>
        {footer}
      </PopoverContent>
    </Popover>
    <Popover open={open === 'filter'} onOpenChange={value => setOpen(value ? 'filter' : undefined)}>
      <PopoverTrigger asChild><Button data-telemetry-id="layers.filter.open" className="studio-layer-search-trigger" variant="ghost" size="icon-xs"
        aria-label={text('筛选图层')} data-active={count > 0 || undefined} title={count ? text('已启用 {0} 项筛选 · {1} 个匹配', [count, result.count]) : text('筛选图层')}><SlidersHorizontal/>{count > 0 && <i/>}</Button></PopoverTrigger>
      <PopoverContent className="studio-layer-search-popover" data-keyframe-interaction="" align="start" collisionPadding={8} aria-label={text('筛选图层')}>
        <label>{text('所属组')}<select aria-label={text('筛选图层分组')} value={filter.groupId} onChange={event => update('groupId', event.target.value)}>
          <option value="">{text('全部图层')}</option>{groups.map(group => <option key={group.node.id} value={group.node.id}>{group.path.map(node => node.label).join(' / ')}</option>)}
        </select></label>
        <label>{text('类型或结构')}<select value={filter.kind} onChange={event => update('kind', event.target.value as LayerSearchFilter['kind'])}>
          <option value="all">{text('全部')}</option><option value="audio">{text('音频')}</option><option value="video">{text('视频')}</option>
          <option value="camera">{text('摄影机')}</option><option value="group">{text('含子图层')}</option>
        </select></label>
        <label>{text('关键帧')}<select value={filter.keys} onChange={event => update('keys', event.target.value as LayerSearchFilter['keys'])}>
          <option value="all">{text('全部')}</option><option value="with">{text('有关键帧')}</option><option value="without">{text('无关键帧')}</option>
        </select></label>
        <label>{text('图层状态')}<select value={filter.state} onChange={event => update('state', event.target.value as LayerSearchFilter['state'])}>
          <option value="all">{text('全部')}</option><option value="selected">{text('已选中')}</option><option value="hidden">{text('已隐藏')}</option>
        </select></label>
        <label className="studio-layer-search-time"><input type="checkbox" data-telemetry-id="layers.filter.current-time" checked={filter.currentTime} onChange={event => update('currentTime', event.target.checked)}/>{text('当前时间范围内')}</label>
        {footer}
      </PopoverContent>
    </Popover>
  </div>;
}
