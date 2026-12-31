import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, BookOpen, CheckSquare, ChevronDown, Copy, EyeOff, FileInput, FolderOpen,
  FolderSearch, GitBranch, ListChecks, MonitorPlay, Pencil, Pin, PinOff,
  Plus, Search, Settings, Trash2, X,
} from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { ButtonGroup } from '@motionharness/ui/button-group';
import { Checkbox } from '@motionharness/ui/checkbox';
import { CornerFrame } from '@motionharness/ui/decoration';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@motionharness/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@motionharness/ui/dropdown-menu';
import { Input } from '@motionharness/ui/input';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@motionharness/ui/tooltip';
import { Empty, TypeBadge, matchesVersion, templateLink } from '@motionharness/studio/template-community';
import { errorText, formatBytes, type Copy as CopyFn, type HomeRequest, type RecentProject } from './studio-home-client.js';

type ProjectFilter = 'all' | 'standard' | 'pro';
type ProjectSort = 'recent' | 'name';

function RecentProjectThumbnail({src}: {src?: string}) {
  const [failed, setFailed] = useState(false);
  return <span className="hub-cover home-project-thumbnail" aria-hidden="true">
    {src && !failed ? <img src={src} alt="" loading="lazy" decoding="async" onError={()=>setFailed(true)}/> : <FolderOpen size={28}/>}
  </span>;
}

function projectTitle(project: RecentProject, copy: CopyFn) {
  return project.title || project.directory.split(/[\\/]/).filter(Boolean).at(-1) || copy('未命名工程', 'Untitled project');
}

function formatRelativeTime(timestamp: number | undefined, copy: CopyFn) {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  if (diffMs < minute) return copy('刚刚', 'Just now');
  if (diffMs < hour) {
    const value = Math.floor(diffMs / minute);
    return copy(`${value} 分钟前`, `${value}m ago`);
  }
  if (diffMs < day) {
    const value = Math.floor(diffMs / hour);
    return copy(`${value} 小时前`, `${value}h ago`);
  }
  const days = Math.floor(diffMs / day);
  if (days < 30) return copy(`${days} 天前`, `${days}d ago`);
  const months = Math.floor(days / 30);
  if (months < 12) return copy(`${months} 个月前`, `${months}mo ago`);
  const years = Math.floor(days / 365);
  return copy(`${years} 年前`, `${years}y ago`);
}

function revealLabel(copy: CopyFn) {
  const platform = typeof navigator !== 'undefined' ? (navigator.platform || navigator.userAgent || '') : '';
  if (/mac/i.test(platform)) return copy('在访达中显示', 'Reveal in Finder');
  if (/win/i.test(platform)) return copy('在资源管理器中显示', 'Show in Explorer');
  return copy('在文件夹中显示', 'Show in folder');
}

export function RecentProjectsSection({
  recent, enabled, copy, request, opening, openError, tutorialBusy, latestVersions,
  communityHref, onOpenTemplate, onOpenRecent, onUpdateRecent, onLaunch, onStartTutorial, onBrowseCommunity,
}: {
  recent: RecentProject[];
  enabled: boolean;
  copy: CopyFn;
  request: HomeRequest;
  opening: string;
  openError: string;
  tutorialBusy: boolean;
  latestVersions: Record<string, { versionId: string; versionNumber: number }>;
  communityHref: (path: string) => string;
  onOpenTemplate?: (path: string) => void;
  onOpenRecent: (directory: string) => Promise<void>;
  onUpdateRecent: (next: RecentProject[]) => void;
  onLaunch: (mode: 'create' | 'open' | 'import', opener: HTMLElement | null) => void;
  onStartTutorial: () => void;
  onBrowseCommunity: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ProjectFilter>('all');
  const [sort, setSort] = useState<ProjectSort>('recent');
  const [managing, setManaging] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [renaming, setRenaming] = useState<RecentProject | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');
  const [deleting, setDeleting] = useState<RecentProject[]>([]);
  const [sizes, setSizes] = useState<(number | null)[]>();
  useEffect(() => {
    if (!deleting.length) return;
    const controller = new AbortController();
    void request<(number | null)[]>('project/sizes', {directories: deleting.map(item => item.directory)}, controller.signal)
      .then(result => { if (!controller.signal.aborted) setSizes(result); })
      .catch(() => { if (!controller.signal.aborted) setSizes([]); });
    return () => controller.abort();
  }, [deleting, request]);
  const [deleteError, setDeleteError] = useState('');
  const noticeTimer = useRef<number | undefined>(undefined);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const showNotice = (text: string) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(text);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 4000);
  };
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  useEffect(() => {
    const valid = new Set(recent.map(item => item.directory));
    setSelected(previous => {
      let changed = false;
      const next = new Set<string>();
      for (const directory of previous) {
        if (valid.has(directory)) next.add(directory);
        else changed = true;
      }
      return changed ? next : previous;
    });
    if (recent.length === 0) setManaging(false);
  }, [recent]);

  useEffect(() => {
    if (!renaming) return;
    const frame = requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [renaming]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = recent.filter(project => {
      if (filter !== 'all' && project.projectType !== filter) return false;
      if (!needle) return true;
      const title = projectTitle(project, copy).toLowerCase();
      return title.includes(needle) || project.directory.toLowerCase().includes(needle);
    });
    return [...list].sort((left, right) => {
      const pinDiff = Number(Boolean(right.pinned)) - Number(Boolean(left.pinned));
      if (pinDiff !== 0) return pinDiff;
      if (sort === 'name') {
        return projectTitle(left, copy).localeCompare(projectTitle(right, copy), undefined, { numeric: true, sensitivity: 'base' });
      }
      return (right.lastOpenedAt ?? 0) - (left.lastOpenedAt ?? 0);
    });
  }, [recent, query, filter, sort, copy]);

  const hasFilters = Boolean(query.trim()) || filter !== 'all';
  const allFilteredSelected = filtered.length > 0 && filtered.every(item => selected.has(item.directory));
  const selectedProjects = useMemo(() => recent.filter(item => selected.has(item.directory)), [recent, selected]);

  const toggleSelect = (directory: string) => {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(directory)) next.delete(directory);
      else next.add(directory);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    setSelected(previous => {
      const next = new Set(previous);
      if (allFilteredSelected) {
        for (const item of filtered) next.delete(item.directory);
      } else {
        for (const item of filtered) next.add(item.directory);
      }
      return next;
    });
  };

  const togglePin = async (project: RecentProject) => {
    if (busy) return;
    setBusy(true); setActionError('');
    try {
      const nextPinned = !project.pinned;
      const result = await request<{ pinned: boolean; recent: RecentProject[] }>('recent/pin', {
        directory: project.directory,
        pinned: nextPinned,
      });
      onUpdateRecent(result.recent);
      showNotice(nextPinned ? copy('已置顶工程。', 'Project pinned.') : copy('已取消置顶。', 'Project unpinned.'));
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const revealProject = async (project: RecentProject) => {
    if (busy) return;
    setBusy(true); setActionError('');
    try {
      await request('project/reveal', { directory: project.directory });
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const copyPath = async (project: RecentProject) => {
    setActionError('');
    try {
      await navigator.clipboard.writeText(project.directory);
      showNotice(copy('已复制工程路径。', 'Copied project path.'));
    } catch {
      setActionError(copy('无法访问剪贴板，请手动复制路径。', 'Could not access clipboard.'));
    }
  };

  const removeFromRecent = async (targets: RecentProject[]) => {
    if (busy || targets.length === 0) return;
    setBusy(true); setActionError('');
    try {
      const result = await request<{ removed: number; recent: RecentProject[] }>('recent/remove', {
        directories: targets.map(item => item.directory),
      });
      onUpdateRecent(result.recent);
      setSelected(previous => {
        const next = new Set(previous);
        for (const item of targets) next.delete(item.directory);
        return next;
      });
      showNotice(
        targets.length === 1
          ? copy('已从最近列表移除（本地文件未删除）。', 'Removed from recent projects (local files kept).')
          : copy(`已从最近列表移除 ${result.removed} 个工程（本地文件未删除）。`, `Removed ${result.removed} projects from recent list (local files kept).`),
      );
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const beginRename = (project: RecentProject) => {
    setRenaming(project);
    setRenameValue(projectTitle(project, copy));
    setRenameError('');
  };

  const submitRename = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!renaming || busy) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError(copy('请输入工程名称。', 'Enter a project name.'));
      return;
    }
    setBusy(true); setRenameError(''); setActionError('');
    try {
      const result = await request<{ title: string; recent: RecentProject[] }>('project/rename', {
        directory: renaming.directory,
        title: trimmed,
      });
      onUpdateRecent(result.recent);
      setRenaming(null);
      showNotice(copy('工程名称已更新。', 'Project renamed.'));
    } catch (cause) {
      setRenameError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const beginDelete = (targets: RecentProject[]) => {
    if (targets.length === 0) return;
    setSizes(undefined);
    setDeleting(targets);
    setDeleteError('');
  };

  const confirmDelete = async () => {
    if (deleting.length === 0 || busy) return;
    setBusy(true); setDeleteError(''); setActionError('');
    try {
      const result = await request<{ deleted: number; recent: RecentProject[] }>('project/delete', {
        directories: deleting.map(item => item.directory),
      });
      onUpdateRecent(result.recent);
      setSelected(previous => {
        const next = new Set(previous);
        for (const item of deleting) next.delete(item.directory);
        return next;
      });
      const count = result.deleted;
      setDeleting([]);
      showNotice(
        count === 1
          ? copy('工程已移至废纸篓。', 'Moved project to Trash.')
          : copy(`已将 ${count} 个工程移至废纸篓。`, `Moved ${count} projects to Trash.`),
      );
    } catch (cause) {
      setDeleteError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const revealText = revealLabel(copy);
  const deleteHasGit = deleting.some(item => item.hasGit);
  const deleteHasOpen = deleting.some(item => item.isOpen);

  return <section className="home-stack home-recent">
    <header className="hub-heading">
      <div>
        <h1>{copy('最近工程', 'Recent projects')}</h1>
        <p>{enabled ? copy('打开本机工程，或从社区模板开始。', 'Open a local project or start with a community template.') : copy('打开本机工程。', 'Open a local project.')}</p>
      </div>
      <div className="home-actions">
        <Button data-telemetry-id="studio.home.new-project" onClick={event => onLaunch('create', event.currentTarget)}>
          <Plus/>{copy('新建工程', 'New project')}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button data-telemetry-id="studio.home.open-menu" variant="outline">
              <FolderOpen/>{copy('打开 / 导入', 'Open / Import')}<ChevronDown size={13} aria-hidden="true"/>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6}>
            <DropdownMenuItem data-telemetry-id="studio.home.open-project" onSelect={() => onLaunch('open', null)}>
              <FolderOpen size={14}/>{copy('打开本机工程文件夹…', 'Open local project…')}
            </DropdownMenuItem>
            <DropdownMenuItem data-telemetry-id="studio.home.import-package" onSelect={() => onLaunch('import', null)}>
              <FileInput size={14}/>{copy('导入 .vmg 工程包…', 'Import .vmg package…')}
            </DropdownMenuItem>
            <DropdownMenuSeparator/>
            <DropdownMenuItem data-telemetry-id="studio.home.start-tutorial" disabled={tutorialBusy} onSelect={onStartTutorial}>
              <BookOpen size={14}/>{copy('快速上手教程', 'Quick start tutorial')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>

    {recent.length > 0 && <div className="home-toolbar" role="region" aria-label={copy('筛选与管理工程', 'Filter and manage projects')}>
      <div className="home-search-box">
        <Search size={15} className="home-search-icon" aria-hidden="true"/>
        <Input
          data-telemetry-id="studio.home.recent.search"
          type="search"
          className="home-search-input"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={copy('搜索工程名称或路径…', 'Search project name or path…')}
          aria-label={copy('搜索最近工程', 'Search recent projects')}
        />
        {query && <button data-telemetry-id="studio.home.recent.search-clear" type="button" className="home-search-clear" aria-label={copy('清除搜索', 'Clear search')} onClick={() => setQuery('')}><X size={14}/></button>}
      </div>

      <div className="home-toolbar-controls">
        <ButtonGroup variant="segmented" className="home-filter-group" aria-label={copy('按工程类型筛选', 'Filter by project type')}>
          {([
            ['all', copy('全部', 'All')],
            ['standard', 'Standard'],
            ['pro', 'Pro'],
          ] as const).map(([value, label]) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant="ghost"
              data-telemetry-id={`studio.home.recent.filter.${value}`}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >{label}</Button>
          ))}
        </ButtonGroup>

        <label className="home-sort-select">
          <span className="sr-only">{copy('排序方式', 'Sort projects')}</span>
          <select
            data-telemetry-id="studio.home.recent.sort"
            value={sort}
            onChange={event => setSort(event.target.value as ProjectSort)}
            aria-label={copy('排序方式', 'Sort projects')}
          >
            <option value="recent">{copy('按最近打开', 'Recently opened')}</option>
            <option value="name">{copy('按名称排序', 'Name (A-Z)')}</option>
          </select>
        </label>

        <Button
          data-telemetry-id="studio.home.recent.manage-toggle"
          className="home-manage-toggle"
          variant={managing ? 'secondary' : 'outline'}
          size="sm"
          onClick={() => { setManaging(value => !value); setSelected(new Set()); }}
        >
          <ListChecks size={15}/>
          {managing ? copy('完成', 'Done') : copy('管理', 'Manage')}
        </Button>
      </div>
    </div>}

    {managing && recent.length > 0 && <div className="home-band home-bulk-bar" role="region" aria-label={copy('批量管理操作', 'Batch management actions')}>
      <div className="home-bulk-summary">
        <Button
          data-telemetry-id="studio.home.recent.select-all"
          variant="ghost"
          size="sm"
          disabled={filtered.length === 0 || busy}
          onClick={toggleSelectAllFiltered}
        >
          <CheckSquare size={15}/>
          {allFilteredSelected ? copy('取消全选', 'Deselect all') : copy('全选当前', 'Select all')}
        </Button>
        <span className="home-bulk-count">
          {copy(`已选 ${selectedProjects.length} 项`, `${selectedProjects.length} selected`)}
        </span>
      </div>
      <div className="home-actions">
        <Button
          data-telemetry-id="studio.home.recent.batch-remove"
          variant="outline"
          size="sm"
          disabled={selectedProjects.length === 0 || busy}
          onClick={() => void removeFromRecent(selectedProjects)}
        >
          <EyeOff size={14}/>{copy('从列表移除', 'Remove from list')}
        </Button>
        <Button
          data-telemetry-id="studio.home.recent.batch-delete"
          variant="destructive"
          size="sm"
          disabled={selectedProjects.length === 0 || busy}
          onClick={() => beginDelete(selectedProjects)}
        >
          <Trash2 size={14}/>{copy('移至废纸篓', 'Move to Trash')}
        </Button>
      </div>
    </div>}

    {notice && <div className="home-band home-notice" role="status">
      <span>{notice}</span>
      <button data-telemetry-id="studio.home.recent.notice-dismiss" type="button" className="home-notice-dismiss" aria-label={copy('关闭提示', 'Dismiss notice')} onClick={() => setNotice('')}><X size={14}/></button>
    </div>}
    {openError && <p role="alert">{openError}</p>}
    {actionError && <p role="alert">{actionError}</p>}

    {recent.length === 0 && <Empty icon={<MonitorPlay size={22}/>} title={copy('这里还没有最近工程', 'No recent projects yet')}>
      {enabled && <Button data-telemetry-id="studio.home.browse-community" variant="outline" onClick={onBrowseCommunity}>{copy('浏览社区模板', 'Browse community templates')}</Button>}
    </Empty>}

    {recent.length > 0 && filtered.length === 0 && <Empty icon={<Search size={22}/>} title={copy('没有匹配的工程', 'No matching projects')}>
      <p>{copy('试试换个关键词，或切换工程类型筛选。', 'Try a different search keyword or project type filter.')}</p>
      {hasFilters && <Button data-telemetry-id="studio.home.recent.clear-filters" variant="outline" onClick={() => { setQuery(''); setFilter('all'); }}>{copy('清除筛选', 'Clear filters')}</Button>}
    </Empty>}

    {!!filtered.length && <TooltipProvider delayDuration={300}>
      <ul className="hub-grid home-project-grid">
        {filtered.map(project => {
          const pinned = project.template, latest = pinned && latestVersions[pinned.templateId];
          const title = projectTitle(project, copy);
          const isOpening = opening === project.directory;
          const isSelected = selected.has(project.directory);
          const relativeTime = formatRelativeTime(project.lastOpenedAt, copy);

          return <CornerFrame key={project.directory} asChild tone="neutral">
            <li className={isSelected ? 'hub-template-tile home-project-tile is-selected' : 'hub-template-tile home-project-tile'}>
              <div className="home-project-main">
                <button
                  type="button"
                  className="hub-template-card home-project-open"
                  data-telemetry-id="studio.home.open-recent"
                  aria-label={managing ? copy('选择工程 ' + title, 'Select ' + title) : copy('打开工程 ' + title, 'Open ' + title)}
                  aria-description={project.directory}
                  aria-pressed={managing ? isSelected : undefined}
                  aria-busy={isOpening || undefined}
                  disabled={Boolean(opening) || busy}
                  onClick={() => managing ? toggleSelect(project.directory) : void onOpenRecent(project.directory)}
                >
                  <div className="home-project-cover-wrap">
                    <RecentProjectThumbnail key={project.previewUrl} src={project.previewUrl}/>
                    {(project.pinned || project.isOpen) && !managing && <span className="home-project-badges">
                      {project.pinned && <span className="home-project-badge home-project-badge--pinned" title={copy('已置顶', 'Pinned')}><Pin size={12} aria-hidden="true"/></span>}
                      {project.isOpen && <span className="home-project-badge home-project-badge--open">{copy('打开中', 'Open')}</span>}
                    </span>}
                  </div>
                  <span className="hub-card-body home-project-body">
                    <span className="hub-card-title home-project-title">
                      <strong title={title}>{isOpening ? copy('正在打开…', 'Opening…') : title}</strong>
                    </span>
                    <span className="hub-card-meta home-project-meta">
                      {project.projectType && <TypeBadge type={project.projectType}/>}
                      {relativeTime && <span className="home-project-time">{relativeTime}</span>}
                      <Tooltip>
                        <TooltipTrigger asChild><span className="home-project-path">{project.directory}</span></TooltipTrigger>
                        <TooltipContent className="home-project-path-tooltip" side="bottom" align="start" sideOffset={6} collisionPadding={12} showArrow={false}>
                          {project.directory}
                        </TooltipContent>
                      </Tooltip>
                    </span>
                  </span>
                </button>

                {managing ? (
                  <div className="home-project-select-control">
                    <Checkbox
                      data-telemetry-id="studio.home.recent.project-select"
                      checked={isSelected}
                      aria-label={copy('勾选工程 ' + title, 'Select ' + title)}
                      onCheckedChange={() => toggleSelect(project.directory)}
                    />
                  </div>
                ) : (
                  <div className="home-project-menu-wrap">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="home-project-menu-trigger"
                          data-telemetry-id="studio.home.recent.menu"
                          aria-label={copy(`管理工程 ${title}`, `Manage ${title}`)}
                          title={copy('管理工程', 'Manage project')}
                          disabled={Boolean(opening) || busy}
                        >
                          <Settings size={15}/>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" sideOffset={6} className="home-project-menu">
                        <DropdownMenuItem data-telemetry-id="studio.home.recent.menu-open" onSelect={() => void onOpenRecent(project.directory)}>
                          <FolderOpen size={14}/>{copy('打开工程', 'Open project')}
                        </DropdownMenuItem>
                        <DropdownMenuItem data-telemetry-id="studio.home.recent.menu-pin" onSelect={() => void togglePin(project)}>
                          {project.pinned ? <PinOff size={14}/> : <Pin size={14}/>}
                          {project.pinned ? copy('取消置顶', 'Unpin') : copy('置顶工程', 'Pin to top')}
                        </DropdownMenuItem>
                        <DropdownMenuItem data-telemetry-id="studio.home.recent.menu-rename" onSelect={() => beginRename(project)}>
                          <Pencil size={14}/>{copy('重命名…', 'Rename…')}
                        </DropdownMenuItem>
                        <DropdownMenuItem data-telemetry-id="studio.home.recent.menu-reveal" onSelect={() => void revealProject(project)}>
                          <FolderSearch size={14}/>{revealText}
                        </DropdownMenuItem>
                        <DropdownMenuItem data-telemetry-id="studio.home.recent.menu-copy-path" onSelect={() => void copyPath(project)}>
                          <Copy size={14}/>{copy('复制工程路径', 'Copy path')}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator/>
                        <DropdownMenuItem data-telemetry-id="studio.home.recent.menu-remove" onSelect={() => void removeFromRecent([project])}>
                          <EyeOff size={14}/>{copy('从最近列表移除', 'Remove from recent')}
                        </DropdownMenuItem>
                        <DropdownMenuItem data-telemetry-id="studio.home.recent.menu-delete" variant="destructive" onSelect={() => beginDelete([project])}>
                          <Trash2 size={14}/>{copy('移至废纸篓…', 'Move to Trash…')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>

              {pinned && latest && !matchesVersion(pinned.versionId, latest) && <div className="hub-card-actions">
                <Button data-telemetry-id="studio.home.view-new-template-version" size="sm" variant="ghost" className="hub-button" onClick={() => {
                  const path = templateLink(pinned.templateId, latest.versionNumber);
                  if (onOpenTemplate) onOpenTemplate(path);
                  else location.assign(communityHref(path));
                }}>{copy('有新版模板', 'New template version')}</Button>
              </div>}
            </li>
          </CornerFrame>;
        })}
      </ul>
    </TooltipProvider>}

    <Dialog open={Boolean(renaming)} onOpenChange={open => { if (!open && !busy) setRenaming(null); }}>
      <DialogContent className="home-manage-dialog">
        <DialogTitle>{copy('重命名工程', 'Rename project')}</DialogTitle>
        <DialogDescription>
          {copy('仅修改工程显示名称（document.json），不会更改磁盘文件夹路径。', 'Updates the project title in document.json without changing its folder path on disk.')}
        </DialogDescription>
        <form className="home-rename-form" onSubmit={event => void submitRename(event)}>
          <Input
            ref={renameInputRef}
            data-telemetry-id="studio.home.recent.rename-input"
            value={renameValue}
            onChange={event => { setRenameValue(event.target.value); if (renameError) setRenameError(''); }}
            placeholder={copy('输入新的工程名称', 'Enter a new project name')}
            aria-label={copy('工程名称', 'Project name')}
            maxLength={200}
            disabled={busy}
          />
          {renaming && <p className="home-manage-path">{renaming.directory}</p>}
          {renameError && <p role="alert">{renameError}</p>}
          <div className="home-dialog-actions">
            <Button data-telemetry-id="studio.home.recent.rename-cancel" type="button" variant="outline" disabled={busy} onClick={() => setRenaming(null)}>{copy('取消', 'Cancel')}</Button>
            <Button type="submit" data-telemetry-id="studio.home.recent.rename-confirm" disabled={busy || !renameValue.trim()}>
              {busy ? copy('保存中…', 'Saving…') : copy('保存名称', 'Save name')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog open={deleting.length > 0} onOpenChange={open => { if (!open && !busy) setDeleting([]); }}>
      <DialogContent className="home-manage-dialog">
        <DialogTitle>
          {deleting.length === 1
            ? copy(`将「${projectTitle(deleting[0], copy)}」移至废纸篓？`, `Move "${projectTitle(deleting[0], copy)}" to Trash?`)
            : copy(`将选中的 ${deleting.length} 个工程移至废纸篓？`, `Move ${deleting.length} projects to Trash?`)}
        </DialogTitle>
        <DialogDescription>
          {copy(
            '这会将整个工程目录及其中的所有文件（包括源码与素材）移至系统废纸篓。目录外的素材、导出文件和已发布的模板不受影响。',
            'This moves the entire project directory and all files inside it (including source code and assets) to your system Trash. External media, exports outside this folder and published templates are unaffected.',
          )}
        </DialogDescription>
        <ul className="home-delete-list">
          {deleting.map((item, index) => (
            <li key={item.directory}>
              <strong>{projectTitle(item, copy)} · {sizes === undefined ? copy('正在计算…', 'Calculating…') : sizes[index] == null ? copy('大小未知', 'Size unavailable') : formatBytes(sizes[index])}</strong>
              <code>{item.directory}</code>
            </li>
          ))}
        </ul>
        {deleteHasGit && <p className="home-delete-warning">
          <GitBranch size={14} aria-hidden="true"/>
          <span>{copy('检测到工程目录包含 Git 仓库（.git），移至废纸篓会一并移走未提交的更改。', 'A Git repository (.git) was detected inside this directory. Moving it to Trash will also remove uncommitted changes.')}</span>
        </p>}
        {deleteHasOpen && <p className="home-delete-warning">
          <AlertTriangle size={14} aria-hidden="true"/>
          <span>{copy('所选工程当前正在打开中，移至废纸篓前会自动关闭对应会话。', 'Selected project is currently open. Its Studio session will be closed before moving to Trash.')}</span>
        </p>}
        {deleteError && <p role="alert">{deleteError}</p>}
        <div className="home-dialog-actions">
          <Button data-telemetry-id="studio.home.recent.delete-cancel" type="button" variant="outline" disabled={busy} onClick={() => setDeleting([])}>{copy('取消', 'Cancel')}</Button>
          <Button
            type="button"
            variant="destructive"
            data-telemetry-id="studio.home.recent.delete-confirm"
            disabled={busy}
            onClick={() => void confirmDelete()}
          >
            <Trash2 size={14}/>
            {busy ? copy('正在移至废纸篓…', 'Moving to Trash…') : copy('移至废纸篓', 'Move to Trash')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}
