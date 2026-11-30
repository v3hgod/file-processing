import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  FolderInput,
  FolderPlus,
  LayoutGrid,
  Lock,
  Sparkles,
  Tag,
  Unlock,
  Users,
  Wand2,
} from 'lucide-react';
import { api } from '../api/client';
import { EMPTY_GALLERY_FILTER, GalleryFilterBar } from '../components/GalleryFilterBar';
import { PhotoCard } from '../components/PhotoCard';
import type {
  AlbumItem,
  AssetItem,
  GalleryFacets,
  GalleryFilterState,
  PersonItem,
  TagDefinition,
  TaxonomyNode,
  TimelineGroup,
} from '../types/api';

const PAGE_SIZE = 240;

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

interface AllLibraryViewProps {
  query: string;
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
  onOpenQuickOrganize: () => void;
  onRefreshLibrary: () => Promise<void>;
  onOpenAsset: (asset: AssetItem) => void;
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
  facets,
  filter,
  onChangeFilter,
  treeRoots,
  albums,
  people = [],
  tagCatalog,
  refreshToken,
  onBatchAssignNode,
  onOpenRenameForAssets,
  onOpenQuickOrganize,
  onRefreshLibrary,
  onOpenAsset,
}: AllLibraryViewProps) {
  const [granularity, setGranularity] = useState<'year' | 'month' | 'day'>('month');
  const [scopeTab, setScopeTab] = useState<'all' | 'normal' | 'junk_suspected' | 'locked'>('all');
  const [thumbSize, setThumbSize] = useState(148);
  const [groups, setGroups] = useState<TimelineGroup[]>([]);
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
  const requestEpochRef = useRef(0);

  const buildQueryParams = useCallback(
    (offsetVal: number) => ({
      triageStatus: scopeTab === 'locked' ? 'all' : scopeTab,
      granularity,
      q: query.trim() || undefined,
      sourceId: filter.sourceId || undefined,
      device: filter.device || undefined,
      mediaKind: filter.mediaKind !== 'all' ? filter.mediaKind : undefined,
      personIds: filter.personIds,
      cities: filter.cities,
      themes: filter.themes,
      tags: filter.tags,
      year: filter.year,
      yearMonth: filter.yearMonth,
      lockedOnly: scopeTab === 'locked' ? true : undefined,
      limit: PAGE_SIZE,
      offset: offsetVal,
    }),
    [scopeTab, granularity, query, filter],
  );

  const loadLibrary = useCallback(async () => {
    const epoch = ++requestEpochRef.current;
    setLoading(true);
    try {
      const res = await api.getTimeline(buildQueryParams(0));
      if (epoch !== requestEpochRef.current) return;
      const firstBatchCount = res.groups.reduce((acc, g) => acc + g.items.length, 0);
      setGroups(res.groups);
      setTotal(res.total);
      setLoadedCount(firstBatchCount);
    } finally {
      if (epoch === requestEpochRef.current) setLoading(false);
    }
  }, [buildQueryParams, refreshToken]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || loadedCount >= total) return;
    const epoch = requestEpochRef.current;
    setLoadingMore(true);
    try {
      const res = await api.getTimeline(buildQueryParams(loadedCount));
      if (epoch !== requestEpochRef.current) return;
      const pageCount = res.groups.reduce((acc, g) => acc + g.items.length, 0);
      setGroups((prev) => mergeTimelineGroups(prev, res.groups));
      setTotal(res.total);
      setLoadedCount((prev) => prev + pageCount);
    } finally {
      if (epoch === requestEpochRef.current) setLoadingMore(false);
    }
  }, [buildQueryParams, loadedCount, loading, loadingMore, total]);

  const loadAllRemaining = async () => {
    if (loading || loadingMore || loadedCount >= total) return;
    const epoch = requestEpochRef.current;
    setLoadingMore(true);
    try {
      let curOffset = loadedCount;
      while (curOffset < total && epoch === requestEpochRef.current) {
        const res = await api.getTimeline({ ...buildQueryParams(curOffset), limit: 600 });
        if (epoch !== requestEpochRef.current) return;
        const cnt = res.groups.reduce((acc, g) => acc + g.items.length, 0);
        if (cnt === 0) break;
        setGroups((prev) => mergeTimelineGroups(prev, res.groups));
        curOffset += cnt;
        setLoadedCount(curOffset);
        setTotal(res.total);
      }
    } finally {
      if (epoch === requestEpochRef.current) setLoadingMore(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => void loadLibrary(), 100);
    return () => clearTimeout(t);
  }, [loadLibrary]);

  useEffect(() => {
    const target = loadMoreRef.current;
    const root = scrollRootRef.current;
    if (!target || !root || loadedCount >= total || loading) return;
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
  }, [loadMore, loadedCount, total, loading]);

  const allItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const flatNodes = useMemo(() => flattenNodes(treeRoots), [treeRoots]);

  const toggleAsset = useCallback((id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  const toggleAllVisible = () => {
    if (selectedIds.length === allItems.length && allItems.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(allItems.map((a) => a.id));
    }
  };

  return (
    <div ref={scrollRootRef} className="scroll-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 顶部标题与状态页签 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 19, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
            <LayoutGrid size={19} color="#0071e3" />
            <span>
              全部图库 ({loadedCount < total ? `已加载 ${loadedCount} / 共 ${total}` : `${total}`} 项)
            </span>
          </h2>
          <div style={{ fontSize: 12.5, color: '#6e6e73', marginTop: 3 }}>
            一站式浏览全部已导入图片与内容，支持按年/月/日、设备、目录源、标签与锁定状态精确筛选及批量管理。
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="date-segmented-bar">
            {(
              [
                ['all', '全部内容'],
                ['normal', '正常照片'],
                ['junk_suspected', '杂图预审'],
                ['locked', '🔒 已锁定'],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                className={`date-seg-btn ${scopeTab === val ? 'active' : ''}`}
                onClick={() => {
                  setSelectedIds([]);
                  setScopeTab(val);
                }}
              >
                {lbl}
              </button>
            ))}
          </div>

          <button type="button" className="btn btn-primary" onClick={onOpenQuickOrganize}>
            <Wand2 size={14} />
            范围一键整理
          </button>
        </div>
      </div>

      {/* 完整夸克/苹果筛选条（含年/月切换条与按年按月按日切换） */}
      <GalleryFilterBar
        facets={facets}
        filter={filter}
        onChangeFilter={onChangeFilter}
        thumbSize={thumbSize}
        onThumbSizeChange={setThumbSize}
        granularity={granularity}
        onGranularityChange={setGranularity}
      />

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
      {allItems.length > 0 && (
        <div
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
              onChange={toggleAllVisible}
            />
            <span>
              {selectedIds.length > 0
                ? `已选择 ${selectedIds.length} / ${allItems.length} 项`
                : `全选当前列表 (${allItems.length} 项)`}
            </span>
          </label>

          {selectedIds.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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

      {loading && groups.length === 0 ? (
        <div className="empty-state">正在加载全库照片...</div>
      ) : groups.length === 0 ? (
        <div className="empty-state" style={{ background: '#fff', borderRadius: 14, border: '1px solid rgba(0,0,0,0.08)' }}>
          <LayoutGrid size={36} color="#94a3b8" />
          <div style={{ fontWeight: 700, fontSize: 15 }}>没有符合当前筛选条件的内容</div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setScopeTab('all');
              onChangeFilter(EMPTY_GALLERY_FILTER);
            }}
          >
            重置所有筛选查看全库
          </button>
        </div>
      ) : (
        <>
          {groups.map((grp) => (
            <section key={grp.year_month} className="timeline-group">
              <h3 className="timeline-group-title">
                <span className="timeline-date-badge">{grp.label}</span>
                <span className="pill-count">{grp.count} 张</span>
              </h3>
              <div
                className="photo-grid"
                style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${thumbSize}px, 1fr))` }}
              >
                {grp.items.map((item) => (
                  <PhotoCard
                    key={item.id}
                    asset={item}
                    selectable
                    checked={selectedSet.has(item.id)}
                    onToggleCheck={toggleAsset}
                    onSelect={onOpenAsset}
                  />
                ))}
              </div>
            </section>
          ))}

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
                  已显示 {loadedCount} / {total} 项（下滑自动续载）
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
                  onClick={() => void loadAllRemaining()}
                >
                  一次性加载全部剩余 ({total - loadedCount})
                </button>
              </>
            ) : (
              <span>已展示完整图库全部 {total} 项</span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
