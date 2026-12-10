import { useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Input } from '@motionharness/ui/input';
import { Popover, PopoverTrigger, PopoverContent } from '@motionharness/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@motionharness/ui/select';
import { useStudioI18n } from '../../lib/i18n.js';
import { emptyLayerSearch, layerFilterCount, type LayerSearch, type LayerSearchFilter } from '../../studio/layer-search.js';

const groupOptionPrefix = 'group:';

function LayerFilterSelect({ label, ariaLabel, telemetryId, value, options, onValueChange }: {
  label: string;
  ariaLabel?: string;
  telemetryId: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onValueChange: (value: string) => void;
}) {
  return <label><span>{label}</span>
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger data-telemetry-id={telemetryId} aria-label={ariaLabel ?? label}><SelectValue/></SelectTrigger>
      <SelectContent position="popper" align="start" sideOffset={4} data-keyframe-interaction="">
        {options.map(option => <SelectItem key={option.value} data-telemetry-id={`${telemetryId}.option`} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  </label>;
}

export function LayerSearchTools({ search, properties = false }: { search: LayerSearch; properties?: boolean }) {
  const { text } = useStudioI18n(), { filter, setFilter, result, groups } = search;
  const [open, setOpen] = useState<'search' | 'filter'>();
  const update = <K extends keyof LayerSearchFilter>(key: K, value: LayerSearchFilter[K]) => setFilter(current => ({ ...current, [key]: value }));
  const count = layerFilterCount(filter);
  const groupOptions = [
    { value: 'all', label: text('全部图层') },
    ...groups.map(group => ({ value: `${groupOptionPrefix}${group.node.id}`, label: group.path.map(node => node.label).join(' / ') })),
  ];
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
      <PopoverContent className="studio-layer-search-popover" data-keyframe-interaction="" align="start" collisionPadding={8} aria-label={text('筛选图层')}
        onInteractOutside={event => { if ((event.target as Element | null)?.closest?.('[data-slot="select-content"],[data-slot="select-item"]')) event.preventDefault(); }}>
        <LayerFilterSelect label={text('所属组')} ariaLabel={text('筛选图层分组')} telemetryId="layers.filter.group"
          value={filter.groupId ? `${groupOptionPrefix}${filter.groupId}` : 'all'} options={groupOptions}
          onValueChange={value => update('groupId', value.startsWith(groupOptionPrefix) ? value.slice(groupOptionPrefix.length) : '')}/>
        <LayerFilterSelect label={text('类型或结构')} telemetryId="layers.filter.kind" value={filter.kind}
          options={[
            { value: 'all', label: text('全部') },
            { value: 'audio', label: text('音频') },
            { value: 'video', label: text('视频') },
            { value: 'camera', label: text('摄影机') },
            { value: 'group', label: text('含子图层') },
          ]}
          onValueChange={value => update('kind', value as LayerSearchFilter['kind'])}/>
        <LayerFilterSelect label={text('关键帧')} telemetryId="layers.filter.keys" value={filter.keys}
          options={[
            { value: 'all', label: text('全部') },
            { value: 'with', label: text('有关键帧') },
            { value: 'without', label: text('无关键帧') },
          ]}
          onValueChange={value => update('keys', value as LayerSearchFilter['keys'])}/>
        <LayerFilterSelect label={text('图层状态')} telemetryId="layers.filter.state" value={filter.state}
          options={[
            { value: 'all', label: text('全部') },
            { value: 'selected', label: text('已选中') },
            { value: 'hidden', label: text('已隐藏') },
          ]}
          onValueChange={value => update('state', value as LayerSearchFilter['state'])}/>
        <label className="studio-layer-search-time"><input type="checkbox" data-telemetry-id="layers.filter.current-time" checked={filter.currentTime} onChange={event => update('currentTime', event.target.checked)}/>{text('当前时间范围内')}</label>
        {footer}
      </PopoverContent>
    </Popover>
  </div>;
}
