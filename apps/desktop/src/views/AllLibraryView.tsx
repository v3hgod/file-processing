import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Film,
  FolderPlus,
  ListFilter,
  Maximize,
  Square,
  SquareCheck,
  ZoomIn,
  ZoomOut,
  FolderInput,
  Image as ImageIcon,
  LayoutGrid,
  Lock,
  Sparkles,
  Tag,
  Unlock,
  Users,
} from 'lucide-react';
import { api, buildThumbUrl } from '../api/client';
import { EMPTY_GALLERY_FILTER, GalleryFilterBar } from '../components/GalleryFilterBar';
import { VirtualPhotoGrid } from './VirtualPhotoGrid';
import type {
  AlbumItem,
  AssetItem,
  GalleryFacets,
  SearchMode,
  GalleryFilterState,
  LibraryScale,
  LibrarySummary,
  PersonItem,
  TagDefinition,
  TaxonomyNode,
  TimelineGroup,
} from '../types/api';

const PAGE_SIZE = 240;

const MEDIA_CATEGORIES = [
  { kind: 'all', label: '全部', heading: '所有内容', Icon: LayoutGrid },
  { kind: 'still_photo', label: '照片', heading: '静态照片', Icon: ImageIcon },
  { kind: 'standalone_video', label: '视频', heading: '视频', Icon: Film },
  { kind: 'live_photo', label: '实况', heading: '实况照片', Icon: CircleDot },
] as const;

function formatLibraryDate(value: string) {
  const [year, month, day] = value.split('-');
  if (!/^\d{4}$/.test(year)) return '未知日期';
  return `${year}年${month ? `${Number(month)}月` : ''}${day ? `${Number(day)}日` : ''}`;
}

function mergeTimelineGroups(prev: TimelineGroup[], incoming: TimelineGroup[]): TimelineGroup[] {
  if (incoming.length === 0) return prev;
  const map = new Map<string, TimelineGroup>();
  const order: string[] = [];
  for (const g of prev) {
    map.set(g.year_month, { ...g, items: [...g.items] });
    order.push(g.year_month);
  }
  for (const g of incoming) {
    const existing = map.get(g.year_month);
    if (!existing) {
      map.set(g.year_month, { ...g, items: [...g.items] });
      order.push(g.year_month);
    } else {
      const seen = new Set(existing.items.map((it) => it.id));
      for (const it of g.items) {
        if (!seen.has(it.id)) {
          existing.items.push(it);
          seen.add(it.id);
        }
      }
      existing.count = existing.items.length;
    }
  }
  return order.map((k) => map.get(k)!);
}

export interface LibraryPreviewNavigation {
  assetId: string;
  previous?: AssetItem;
  neighbors: AssetItem[];
  next?: AssetItem;
}

export type LibraryScope = 'all' | 'normal' | 'junk_suspected' | 'locked';

interface AllLibraryViewProps {
  onAddFolders: () => Promise<void>;
  onClearQuery: () => void;
  hasSources: boolean;
  preferredThumbSize: number;
  gridGap: number;
  onPageSettled?: () => void;
  scopeTab: LibraryScope;
  onChangeScope: (scope: LibraryScope) => void;
  onBatchTriage: (ids: string[], status: 'normal' | 'ignored') => Promise<void>;
  onBatchTrashJunk: (ids: string[]) => Promise<void>;
  query: string;
  searchMode: SearchMode;
  facets: GalleryFacets | null;
  filter: GalleryFilterState;
  onChangeFilter: (next: GalleryFilterState) => void;
  treeRoots: TaxonomyNode[];
  albums: AlbumItem[];
  people?: PersonItem[];
  tagCatalog: TagDefinition[];
  refreshToken: number;
  onBatchAssignNode: (assetIds: string[], nodeId: string) => Promise<void>;
  onOpenRenameForAssets: (assetIds: string[], scopeLabel: string) => void;
  onRefreshLibrary: () => Promise<void>;
  onOpenAsset: (asset: AssetItem | null) => void;
  previewAssetId?: string;
  onPreviewNavigation: (navigation: LibraryPreviewNavigation | null) => void;
}

function flattenNodes(roots: TaxonomyNode[]): Array<{ id: string; label: string }> {
  const out: Array<{ id: string; label: string }> = [];
  function walk(node: TaxonomyNode, prefix: string) {
    out.push({ id: node.id, label: prefix ? `${prefix} / ${node.name}` : node.name });
    for (const c of node.children) walk(c, prefix ? `${prefix} / ${node.name}` : node.name);
  }
  for (const r of roots) walk(r, '');
  return out;
}

export function AllLibraryView({
  query,
  searchMode,
  facets,
  filter,
  onChangeFilter,
  scopeTab,
  onChangeScope,
  onBatchTriage,
  onBatchTrashJunk,
  treeRoots,
  albums,
  people = [],
  tagCatalog,
  refreshToken,
  onBatchAssignNode,
  onOpenRenameForAssets,
  onRefreshLibrary,
  onOpenAsset,
  previewAssetId,
  onPreviewNavigation,
  onAddFolders,
  onClearQuery,
  hasSources,
  preferredThumbSize,
  gridGap,
  onPageSettled,
}: AllLibraryViewProps) {
  const [granularity, setGranularity] = useState<LibraryScale>('all');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  const filterPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!filtersOpen) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !filterPanel.current?.contains(target) && !filterButton.current?.contains(target)) {
        setFiltersOpen(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFiltersOpen(false);
        filterButton.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [filtersOpen]);
  const [selecting, setSelecting] = useState(false);
  const [originalRatio, setOriginalRatio] = useState(false);
  const [summaries, setSummaries] = useState<LibrarySummary[]>([]);
  const drillHistory = useRef<Array<{ filter: GalleryFilterState; scale: LibraryScale; scrollTop: number; loaded: number }>>([]);
  const restoreScroll = useRef<number | null>(null);
  const restoreLoaded = useRef(0);
  const isSummary = granularity === 'year' || granularity === 'month';
  const [zoomOverride, setThumbSize] = useState<number | null>(null);
  const thumbSize = zoomOverride ?? preferredThumbSize;
  const [groups, setGroups] = useState<TimelineGroup[]>([]);
  const [matchedPerson, setMatchedPerson] = useState(false);
  const [total, setTotal] = useState(0);
  const [loadedCount, setLoadedCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [targetNodeId, setTargetNodeId] = useState('domain_photo');
  const [targetAlbumId, setTargetAlbumId] = useState('');
  const [targetPersonId, setTargetPersonId] = useState('');
  const [targetTag, setTargetTag] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const scrollRootRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const requestRef = useRef<{ controller: AbortController; busy: boolean } | null>(null);
  const queryRef = useRef('');
  const loadedRef = useRef(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  const buildQueryParams = useCallback(
    (offsetVal: number) => ({
      triageStatus: scopeTab === 'locked' ? 'all' : scopeTab,
      granularity,
      summary: isSummary,
      q: query.trim() || undefined,
      searchMode: query.trim() ? searchMode : undefined,
      sourceId: filter.sourceId || undefined,
      device: filter.device || undefined,
      mediaKind: filter.mediaKind !== 'all' ? filter.mediaKind : undefined,
      personIds: filter.personIds,
      cities: filter.cities,
      themes: filter.themes,
      tags: filter.tags,
      year: filter.year,
      yearMonth: filter.yearMonth,
      day: filter.day,
      lockedOnly: scopeTab === 'locked' ? true : undefined,
      limit: PAGE_SIZE,
      offset: offsetVal,
    }),
    [scopeTab, granularity, isSummary, query, filter, searchMode],
  );

  const scopeKey = JSON.stringify(buildQueryParams(0));
  const loadPages = useCallback(async (mode: 'refresh' | 'next' | 'all') => {
    const request = requestRef.current;
    if (!request || request.busy || (mode !== 'refresh' && loadedRef.current >= total)) return;
    request.busy = true;
    const { signal } = request.controller;
    setLoadError(null);
    if (mode === 'refresh') setLoading(true);
    else setLoadingMore(true);
    try {
      let offset = mode === 'refresh' ? 0 : loadedRef.current;
      let target = mode === 'refresh' ? Math.max(PAGE_SIZE, loadedRef.current, restoreLoaded.current) : total;
      let refreshed: TimelineGroup[] = [];
      let refreshedSummaries: LibrarySummary[] = [];
      do {
        const limit = mode === 'next' ? PAGE_SIZE : Math.min(600, Math.max(PAGE_SIZE, target - offset));
        const page = await api.getTimeline({ ...buildQueryParams(offset), limit }, signal);
        if (signal.aborted) return;
        setMatchedPerson(page.matched_person === true);
        const periodItems = page.summaries ?? [];
        const count = isSummary ? periodItems.length : page.groups.reduce((sum, group) => sum + group.items.length, 0);
        offset += count;
        target = mode === 'refresh' ? Math.min(target, page.total) : page.total;
        if (mode === 'refresh') {
          refreshed = mergeTimelineGroups(refreshed, page.groups);
          refreshedSummaries.push(...periodItems);
        } else {
          setGroups((old) => mergeTimelineGroups(old, page.groups));
          if (isSummary) setSummaries((old) => [...old, ...periodItems]);
          loadedRef.current = offset;
          setLoadedCount(offset);
          setTotal(count ? page.total : offset);
        }
        if (mode === 'refresh' && (!count || offset >= target)) {
          setGroups(refreshed);
          setSummaries(refreshedSummaries);
          loadedRef.current = offset;
          setLoadedCount(offset);
          setTotal(page.total);
          const validIds = new Set(refreshed.flatMap((group) => group.items.map((asset) => asset.id)));
          setSelectedIds((old) => old.filter((id) => validIds.has(id)));
        }
        if (!count || mode === 'next') break;
      } while (offset < target);
    } catch (error) {
      if (!signal.aborted) setLoadError(String(error));
    } finally {
      if (!signal.aborted) {
        onPageSettled?.();
        request.busy = false;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [buildQueryParams, isSummary, total, onPageSettled]);

  const loadPagesRef = useRef(loadPages);
  useLayoutEffect(() => {
    loadPagesRef.current = loadPages;
  }, [loadPages]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    requestRef.current = { controller, busy: false };
    const scopeChanged = scopeKey !== queryRef.current;
    queryRef.current = scopeKey;
    if (scopeChanged) {
      setMatchedPerson(false);
      setGroups([]);
      setSummaries([]);
      setTotal(0);
      setSelectedIds([]);
      setLoadedCount(0);
      loadedRef.current = 0;
      if (scrollRootRef.current) scrollRootRef.current.scrollTop = 0;
      onOpenAsset(null);
    }
    setLoadError(null);
    setLoading(true);
    setLoadingMore(false);
    const timer = setTimeout(() => void loadPagesRef.current('refresh'), query.trim() ? 100 : 0);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [scopeKey, refreshToken, onOpenAsset, query]);

  useLayoutEffect(() => {
    if (!loadedCount || restoreScroll.current === null || !scrollRootRef.current) return;
    const top = restoreScroll.current;
    const frame = requestAnimationFrame(() => {
      if (scrollRootRef.current) scrollRootRef.current.scrollTop = top;
      restoreScroll.current = null;
      restoreLoaded.current = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [loadedCount, scopeKey]);

  const drill = (key: string, scale: 'year' | 'month' | 'day') => {
    if (!/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(key)) return;
    drillHistory.current.push({ filter, scale: granularity, scrollTop: scrollRootRef.current?.scrollTop ?? 0, loaded: loadedCount });
    onChangeFilter({
      ...filter,
      year: key.slice(0, 4),
      yearMonth: scale === 'year' ? 'all' : key.slice(0, 7),
      day: scale === 'day' ? key : 'all',
    });
    setGranularity(scale === 'year' ? 'month' : scale === 'month' ? 'day' : 'all');
  };

  const goBack = () => {
    const previous = drillHistory.current.pop();
    if (!previous) return;
    const sameMediaKind = previous.filter.mediaKind === filter.mediaKind;
    restoreScroll.current = sameMediaKind ? previous.scrollTop : null;
    restoreLoaded.current = sameMediaKind ? previous.loaded : 0;
    setGranularity(previous.scale);
    onChangeFilter({ ...previous.filter, mediaKind: filter.mediaKind });
  };

  const loadLibrary = () => loadPages('refresh');
  const loadMore = useCallback(() => loadPages('next'), [loadPages]);

  useEffect(() => {
    const target = loadMoreRef.current;
    const root = scrollRootRef.current;
    if (!target || !root || loadedCount >= total || loading || loadingMore || loadError) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadMore();
        }
      },
      { root, rootMargin: '700px 0px' },
    );
    obs.observe(target);
    return () => obs.disconnect();
  }, [loadMore, loadedCount, total, loading, loadingMore, loadError]);

  const allItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const previewIndex = previewAssetId ? allItems.findIndex((asset) => asset.id === previewAssetId) : -1;
  useEffect(() => {
    if (!previewAssetId || previewIndex < 0) {
      onPreviewNavigation(null);
      return;
    }
    onPreviewNavigation({ assetId: previewAssetId, previous: allItems[previewIndex - 1], next: allItems[previewIndex + 1],
      neighbors: allItems.slice(Math.max(0, previewIndex - 3), previewIndex + 4) });
    if (previewIndex === allItems.length - 1 && loadedCount < total && !loading && !loadError) void loadMore();
  }, [previewAssetId, previewIndex, allItems, onPreviewNavigation, loadedCount, total, loading, loadError, loadMore]);
  const flatNodes = useMemo(() => flattenNodes(treeRoots), [treeRoots]);

  const toggleAsset = useCallback((id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const toggleAllLoaded = () => {
    if (selectedIds.length === allItems.length && allItems.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(allItems.map((a) => a.id));
    }
  };

  const chooseScale = (scale: LibraryScale) => {
    if (scale === granularity) return;
    drillHistory.current = [];
    setGranularity(scale);
    onChangeFilter({ ...filter, year: 'all', yearMonth: 'all', day: 'all' });
  };
  const mediaCategory = MEDIA_CATEGORIES.find(({ kind }) => kind === filter.mediaKind);
  const filterCount = Number(Boolean(filter.sourceId)) + Number(Boolean(filter.device))
    + Number(!mediaCategory) + filter.personIds.length + filter.cities.length + filter.themes.length
    + (filter.tags?.length ?? 0) + Number(scopeTab !== 'all');
  const periodLabel = [filter.day, filter.yearMonth, filter.year].find((value) => value && value !== 'all');
  const countUnit = filter.mediaKind === 'video' || filter.mediaKind === 'standalone_video' ? '个视频' : filter.mediaKind === 'live_photo' ? '张实况照片'
    : filter.mediaKind === 'all' && facets?.media_types.some(({ id, count }) => id === 'video' && count > 0) ? '项' : '张照片';
  const emptyType = mediaCategory && mediaCategory.kind !== 'all' ? mediaCategory.heading : '内容';
  const monthSections = new Map<string, LibrarySummary[]>();
  if (granularity === 'month') {
    for (const period of summaries) {
      const year = period.key?.slice(0, 4) || '';
      const section = monthSections.get(year);
      if (section) section.push(period);
      else monthSections.set(year, [period]);
    }
  }
  const zoom = (delta: number) => setThumbSize(Math.max(88, Math.min(256, thumbSize + delta)));

  return (
    <section className="library-screen" aria-label="照片图库">
      <div className="library-toolbar">
        <div className="library-heading-row">
          <div className="library-toolbar-context">
            {drillHistory.current.length > 0 && <button type="button" className="btn command-icon" onClick={goBack} aria-label="返回上一级">
              <ArrowLeft size={17} />
            </button>}
            <div className="library-toolbar-caption">
              <h1>{periodLabel ? formatLibraryDate(periodLabel) : query.trim() ? (matchedPerson ? `人物 · ${query.trim()}` : '搜索结果')
                : granularity === 'year' ? '按年浏览' : granularity === 'month' ? '按月浏览'
                  : granularity === 'day' ? '按日浏览' : filter.mediaKind === 'screenshot' ? '截图' : mediaCategory?.heading ?? '筛选结果'}</h1>
              <small>{total.toLocaleString('zh-CN')} {isSummary ? '个时段' : countUnit}</small>
            </div>
          </div>
          <div className="photos-segments" role="group" aria-label="图库时间视图">
            {([['year', '年'], ['month', '月'], ['day', '日'], ['all', '网格']] as const).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={granularity === value}
                onClick={() => chooseScale(value)}>{label}</button>
            ))}
          </div>
        </div>
        <div className="library-toolbar-main">
          <div className="library-media-categories" role="group" aria-label="图库媒体分类">
            {MEDIA_CATEGORIES.map(({ kind, label, Icon }) => (
              <button key={kind} type="button" aria-pressed={filter.mediaKind === kind}
                onClick={() => {
                  setFiltersOpen(false);
                  if (filter.mediaKind !== kind) onChangeFilter({ ...filter, mediaKind: kind });
                }}>
                <Icon size={17} aria-hidden="true" />{label}
              </button>
            ))}
          </div>
          <div className="library-toolbar-tools">
            {!isSummary && <div className="library-zoom" aria-label="缩略图大小">
              <button type="button" className="btn command-icon" onClick={() => zoom(-8)} disabled={thumbSize <= 88} aria-label="缩小缩略图"><ZoomOut size={16} /></button>
              <input type="range" min={88} max={256} step={4} value={thumbSize} aria-label="缩略图大小"
                onChange={(event) => setThumbSize(Number(event.target.value))} />
              <button type="button" className="btn command-icon" onClick={() => zoom(8)} disabled={thumbSize >= 256} aria-label="放大缩略图"><ZoomIn size={16} /></button>
            </div>}
            {!isSummary && <button type="button" className="btn command-icon" aria-pressed={originalRatio}
              aria-label={originalRatio ? '切换为正方形' : '切换为原始比例'} title={originalRatio ? '切换为正方形' : '切换为原始比例'}
              onClick={() => setOriginalRatio(!originalRatio)}>{originalRatio ? <Maximize size={17} /> : <Square size={17} />}</button>}
            <button type="button" className="btn library-label-tool" aria-expanded={filtersOpen} ref={filterButton}
              onClick={() => setFiltersOpen(!filtersOpen)}><ListFilter size={16} /><span>筛选{filterCount ? ' ' + filterCount : ''}</span></button>
            {!isSummary && loadedCount > 0 && <button type="button" className="btn library-label-tool" aria-pressed={selecting}
              onClick={() => { setSelecting(!selecting); if (selecting) setSelectedIds([]); }}>
              <SquareCheck size={16} /><span>{selecting ? '完成' : '选择'}</span>
            </button>}
          </div>
        </div>
        {filtersOpen && <div className="library-filters-panel" ref={filterPanel}>
          <label className="library-scope-label">照片范围
            <select className="gf-select" value={scopeTab} onChange={(event) => onChangeScope(event.target.value as LibraryScope)}>
              <option value="all">全部内容</option><option value="normal">正常照片</option>
              <option value="junk_suspected">杂图预审</option><option value="locked">已锁定</option>
            </select>
          </label>
          <GalleryFilterBar facets={facets} filter={filter} onChangeFilter={(next) => {
            drillHistory.current = [];
            onChangeFilter(next.year !== filter.year || next.yearMonth !== filter.yearMonth ? { ...next, day: 'all' } : next);
          }} />

      {/* 标签快速筛选项（涵盖常用及预设标签） */}
      {tagCatalog.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            overflowX: 'auto',
            padding: '2px 2px 6px',
          }}
        >
          <span style={{ fontSize: 11.5, color: '#6e6e73', fontWeight: 700, flexShrink: 0 }}>
            <Tag size={12} style={{ verticalAlign: 'text-bottom', marginRight: 3 }} />
            标签筛选：
          </span>
          {tagCatalog.slice(0, 22).map((tg) => {
            const active = (filter.tags ?? []).includes(tg.name);
            return (
              <button
                key={tg.id}
                type="button"
                className={`date-pill ${active ? 'active' : ''}`}
                onClick={() => {
                  const cur = filter.tags ?? [];
                  onChangeFilter({
                    ...filter,
                    tags: active ? cur.filter((x) => x !== tg.name) : [...cur, tg.name],
                  });
                }}
                title={`${tg.category} · ${tg.asset_count} 张`}
              >
                {tg.emoji} {tg.name}
                <span style={{ opacity: 0.7, marginLeft: 4 }}>{tg.asset_count}</span>
              </button>
            );
          })}
        </div>
      )}

        </div>}
      </div>
      <div ref={scrollRootRef} className="scroll-view library-scroll" data-time-scale={granularity}>

      {notice && (
        <div
          style={{
            background: '#eef6ff',
            border: '1px solid rgba(0,113,227,0.22)',
            borderRadius: 12,
            padding: '8px 14px',
            fontSize: 12.5,
            color: '#005bb5',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{notice}</span>
          <button type="button" className="btn" style={{ height: 24, fontSize: 11 }} onClick={() => setNotice(null)}>
            关闭
          </button>
        </div>
      )}

      {/* 批量管理操作工具条 */}
      {selecting && allItems.length > 0 && (
        <div
          className="library-selection"
          style={{
            background: '#fff',
            borderRadius: 12,
            border: '1px solid rgba(0,0,0,0.08)',
            padding: '10px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12.5, fontWeight: 700 }}>
            <input
              type="checkbox"
              checked={allItems.length > 0 && selectedIds.length === allItems.length}
              onChange={toggleAllLoaded}
            />
            <span>
              {selectedIds.length > 0
                ? `已选择 ${selectedIds.length} / ${allItems.length} 个已加载项目`
                : `全选已加载 (${allItems.length} 项)`}
            </span>
          </label>
          {loadedCount < total && <span>加载全部后可全选当前筛选结果</span>}

          {selectedIds.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {scopeTab === 'junk_suspected' && (
                <>
                  <button type="button" className="btn" onClick={() => void onBatchTriage(selectedIds, 'normal').then(() => setSelectedIds([]))}>恢复为正常照片</button>
                  <button type="button" className="btn" onClick={() => void onBatchTriage(selectedIds, 'ignored').then(() => setSelectedIds([]))}>忽略</button>
                  <button type="button" className="btn" onClick={() => void onBatchTrashJunk(selectedIds)}>移至回收站</button>
                </>
              )}
              <button
                type="button"
                className="btn"
                style={{ height: 30, fontSize: 12 }}
                onClick={async () => {
                  const res = await api.batchToggleAssetLock(selectedIds, true);
                  setNotice(`已锁定 ${res.updated} 张照片：后续全库更改、重命名或删除都会自动保护跳过。`);
                  setSelectedIds([]);
                  await Promise.all([loadLibrary(), onRefreshLibrary()]);
                }}
              >
                <Lock size={13} />
                锁定
              </button>
              <button
                type="button"
                className="btn"
                style={{ height: 30, fontSize: 12 }}
                onClick={async () => {
                  const res = await api.batchToggleAssetLock(selectedIds, false);
                  setNotice(`已解锁 ${res.updated} 张照片。`);
                  setSelectedIds([]);
                  await Promise.all([loadLibrary(), onRefreshLibrary()]);
                }}
              >
                <Unlock size={13} />
                解锁
              </button>

              {tagCatalog.length > 0 && (
                <>
                  <select
                    value={targetTag}
                    onChange={(e) => setTargetTag(e.target.value)}
                    style={{ height: 30, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12 }}
                  >
                    <option value="">选择标签...</option>
                    {tagCatalog.map((t) => (
                      <option key={t.id} value={t.name}>
                        {t.emoji} {t.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 30, fontSize: 12 }}
                    disabled={!targetTag}
                    onClick={async () => {
                      const res = await api.batchUpdateAssetTags(selectedIds, [targetTag], []);
                      setNotice(
                        `已为 ${res.updated_assets} 张照片打上标签「${targetTag}」${res.skipped_locked > 0 ? `（跳过 ${res.skipped_locked} 张锁定照片）` : ''}`,
                      );
                      setSelectedIds([]);
                      await Promise.all([loadLibrary(), onRefreshLibrary()]);
                    }}
                  >
                    <Tag size={13} />
                    贴标签
                  </button>
                </>
              )}

              {albums.length > 0 && (
                <>
                  <select
                    value={targetAlbumId}
                    onChange={(e) => setTargetAlbumId(e.target.value)}
                    style={{ height: 30, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12, maxWidth: 140 }}
                  >
                    <option value="">选定目标图集...</option>
                    {albums.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} ({a.asset_count})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 30, fontSize: 12 }}
                    disabled={!targetAlbumId}
                    onClick={async () => {
                      const res = await api.addAssetsToAlbum(targetAlbumId, selectedIds);
                      setNotice(`已手动将 ${res.added} 张照片加入目标图集。`);
                      setSelectedIds([]);
                      await onRefreshLibrary();
                    }}
                  >
                    <FolderPlus size={13} />
                    加入图集
                  </button>
                </>
              )}

              {people.length > 0 && (
                <>
                  <select
                    value={targetPersonId}
                    onChange={(e) => setTargetPersonId(e.target.value)}
                    style={{ height: 30, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12, maxWidth: 140 }}
                  >
                    <option value="">选定目标人像...</option>
                    {people.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name || p.display_label} ({p.asset_count})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 30, fontSize: 12 }}
                    disabled={!targetPersonId}
                    onClick={async () => {
                      const res = await api.moveAssetsToPerson(selectedIds, targetPersonId);
                      const targetP = people.find((p) => p.id === targetPersonId);
                      setNotice(
                        `已将 ${res.added + res.moved} 张照片归入人像「${targetP?.name || targetP?.display_label || '人物'}」。`,
                      );
                      setSelectedIds([]);
                      await onRefreshLibrary();
                    }}
                  >
                    <Users size={13} />
                    归入人像
                  </button>
                </>
              )}

              <select
                value={targetNodeId}
                onChange={(e) => setTargetNodeId(e.target.value)}
                style={{ height: 30, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12, maxWidth: 140 }}
              >
                {flatNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn"
                style={{ height: 30, fontSize: 12 }}
                onClick={async () => {
                  await onBatchAssignNode(selectedIds, targetNodeId);
                  setSelectedIds([]);
                  await loadLibrary();
                }}
              >
                <FolderInput size={13} />
                归入节点
              </button>

              <button
                type="button"
                className="btn btn-primary"
                style={{ height: 30, fontSize: 12 }}
                onClick={() => onOpenRenameForAssets(selectedIds, `全部图库已选 (${selectedIds.length} 张)`)}
              >
                <Sparkles size={13} />
                重命名
              </button>
            </div>
          )}
        </div>
      )}

      {loadError && (
        <div className="empty-state" role="status">
          <span>图库加载失败 · {loadError}</span>
          <button type="button" className="btn" onClick={() => void loadPages(loadedRef.current < total ? 'next' : 'refresh')}>重试</button>
        </div>
      )}
      {loading && loadedCount === 0 ? (
        <div className="empty-state">正在加载图库…</div>
      ) : loadedCount === 0 ? (
        <div className="library-empty">
          <span className="library-empty-icon" aria-hidden="true"><LayoutGrid size={32} strokeWidth={1.5} /></span>
          <h2>{hasSources ? `当前范围暂无${emptyType}` : '添加你的照片和视频目录'}</h2>
          {hasSources ? (
            (filterCount > 0 || periodLabel || query.trim()) && <button type="button" className="btn" onClick={() => {
              drillHistory.current = [];
              onClearQuery();
              onChangeScope('all');
              onChangeFilter({ ...EMPTY_GALLERY_FILTER, mediaKind: mediaCategory?.kind ?? 'all' });
            }}>清除筛选</button>
          ) : (
            <button type="button" className="btn command-import" onClick={() => void onAddFolders()}>
              <FolderPlus size={16} /> 导入本地目录
            </button>
          )}
        </div>
      ) : (
        <>
          {granularity === 'year' ? (
            <div className="library-period-grid" data-scale="year">
              {summaries.map((period) => <button type="button" className="library-period library-year-cover" key={period.key}
                disabled={!/^\d{4}$/.test(period.key)} onClick={() => drill(period.key, 'year')}>
                <img src={buildThumbUrl(period.cover_id)} alt="" loading="lazy" decoding="async" />
                <span><b>{formatLibraryDate(period.key ?? '')}</b><small>{period.count.toLocaleString('zh-CN')} {countUnit}</small></span>
              </button>)}
            </div>
          ) : granularity === 'month' ? (
            <div className="library-month-sections">
              {[...monthSections].map(([year, periods]) => <section className="library-month-section" key={year}>
                {periodLabel !== year && <h2>{formatLibraryDate(year)}</h2>}
                <div className="library-period-grid" data-scale="month">
                  {periods.map((period) => {
                    const covers = period.cover_ids?.length ? period.cover_ids : [period.cover_id];
                    const title = formatLibraryDate(period.key ?? '');
                    return <button type="button" className="library-period library-month-cover" key={period.key}
                      aria-label={`${title}，${period.count} ${countUnit}`} disabled={!/^\d{4}-\d{2}$/.test(period.key)}
                      onClick={() => drill(period.key, 'month')}>
                      <span className="library-month-images" data-count={covers.length}>
                        {covers.map((id) => <img key={id} src={buildThumbUrl(id)} alt="" loading="lazy" decoding="async" />)}
                      </span>
                      <span className="library-month-caption"><b>{title.slice(5) || title}</b>
                        <small>{period.count.toLocaleString('zh-CN')} {countUnit}</small><ChevronRight size={15} /></span>
                    </button>;
                  })}
                </div>
              </section>)}
            </div>
          ) : (
            <VirtualPhotoGrid
              groups={groups}
              gap={gridGap}
              thumbSize={thumbSize}
              originalRatio={originalRatio}
              showHeadings={granularity === 'day'}
              onOpenGroup={granularity === 'day' ? (key) => drill(key, 'day') : undefined}
              scrollRoot={scrollRootRef}
              selecting={selecting}
              selected={selectedSet}
              onToggle={toggleAsset}
              onOpen={onOpenAsset}
            />
          )}

          <div
            ref={loadMoreRef}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              padding: '12px 16px 24px',
              color: '#64748b',
              fontSize: 12.5,
            }}
          >
            {loadedCount < total ? (
              <>
                <span>
                  已加载 {loadedCount} / {total} 项（下滑自动续载）
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  <ChevronDown size={14} />
                  {loadingMore ? '加载中...' : `继续加载 ${Math.min(PAGE_SIZE, total - loadedCount)} 项`}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={loadingMore}
                  onClick={() => void loadPages('all')}
                >
                  一次性加载全部剩余 ({total - loadedCount})
                </button>
              </>
            ) : !isSummary && (
              <span>已加载全部 {total} 项</span>
            )}
          </div>
        </>
      )}
      </div>
    </section>
  );
}
