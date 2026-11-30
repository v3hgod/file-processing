import { useMemo, useState } from 'react';
import { Calendar, CheckCheck, EyeOff, FolderInput, Sparkles, Tag, Trash2 } from 'lucide-react';
import { EMPTY_GALLERY_FILTER, GalleryFilterBar } from '../components/GalleryFilterBar';
import { PhotoCard } from '../components/PhotoCard';
import type {
  AssetItem,
  GalleryFacets,
  GalleryFilterState,
  TaxonomyNode,
  TimelineGroup,
} from '../types/api';

interface TimelineViewProps {
  groups: TimelineGroup[];
  facets: GalleryFacets | null;
  filter: GalleryFilterState;
  onChangeFilter: (next: GalleryFilterState) => void;
  granularity: 'year' | 'month' | 'day';
  onGranularityChange: (g: 'year' | 'month' | 'day') => void;
  triageFilter?: 'all' | 'normal' | 'junk_suspected';
  treeRoots: TaxonomyNode[];
  onBatchAssignNode: (assetIds: string[], nodeId: string) => Promise<void>;
  onBatchTriage?: (assetIds: string[], status: 'normal' | 'ignored') => Promise<void>;
  onBatchTrashJunk?: (assetIds: string[]) => Promise<void>;
  onOpenRenameForAssets: (assetIds: string[], scopeLabel: string) => void;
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

export function TimelineView({
  groups,
  facets,
  filter,
  onChangeFilter,
  granularity,
  onGranularityChange,
  triageFilter = 'all',
  treeRoots,
  onBatchAssignNode,
  onBatchTriage,
  onBatchTrashJunk,
  onOpenRenameForAssets,
  onOpenAsset,
}: TimelineViewProps) {
  const [thumbSize, setThumbSize] = useState(148);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [targetNodeId, setTargetNodeId] = useState('domain_photo');

  const allItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const flatNodes = useMemo(() => flattenNodes(treeRoots), [treeRoots]);
  const yearsList = facets?.years ?? [];

  const toggleAsset = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleGroup = (items: AssetItem[]) => {
    const ids = items.map((i) => i.id);
    const allChecked = ids.length > 0 && ids.every((id) => selectedSet.has(id));
    if (allChecked) {
      const removeSet = new Set(ids);
      setSelectedIds((prev) => prev.filter((id) => !removeSet.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...ids])));
    }
  };

  const toggleAllVisible = () => {
    if (selectedIds.length === allItems.length && allItems.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(allItems.map((a) => a.id));
    }
  };

  return (
    <div className="timeline-shell">
      <div className="scroll-view" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <GalleryFilterBar
          facets={facets}
          filter={filter}
          onChangeFilter={onChangeFilter}
          thumbSize={thumbSize}
          onThumbSizeChange={setThumbSize}
          granularity={granularity}
          onGranularityChange={onGranularityChange}
        />

        {/* 杂图预审专用快捷批处理台 */}
        {triageFilter === 'junk_suspected' && (
          <div className="triage-batch-bar">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13.5, color: '#9a3412' }}>
                <Sparkles size={15} />
                <span>杂图预审工作台（当前待审 {allItems.length} 张）</span>
              </div>
              <div style={{ fontSize: 12, color: '#9a3412', opacity: 0.9, marginTop: 3 }}>
                自动识别手机截屏、微信缓存、表情包贴纸及严重糊片。操作说明：点「全选本页」后，误判的好照片点「恢复正常」，确定无用点「移入回收站」安全清理。
              </div>
            </div>
            {allItems.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                <button type="button" className="btn" onClick={toggleAllVisible}>
                  <CheckCheck size={14} />
                  {selectedIds.length === allItems.length ? '取消全选' : '全选本页杂图'}
                </button>
                {onBatchTriage && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={async () => {
                      const ids = selectedIds.length > 0 ? selectedIds : allItems.map((a) => a.id);
                      await onBatchTriage(ids, 'normal');
                      setSelectedIds([]);
                    }}
                  >
                    {selectedIds.length > 0 ? `恢复所选 (${selectedIds.length})` : '恢复当前全部为正常'}
                  </button>
                )}
                {onBatchTrashJunk && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={selectedIds.length === 0}
                    onClick={async () => {
                      await onBatchTrashJunk(selectedIds);
                      setSelectedIds([]);
                    }}
                  >
                    <Trash2 size={14} />
                    移入回收站 ({selectedIds.length})
                  </button>
                )}
                {onBatchTriage && (
                  <button
                    type="button"
                    className="btn"
                    disabled={selectedIds.length === 0}
                    onClick={async () => {
                      await onBatchTriage(selectedIds, 'ignored');
                      setSelectedIds([]);
                    }}
                  >
                    <EyeOff size={14} />
                    忽略 ({selectedIds.length})
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 全选 & 批量处理栏（参考夸克网盘全选交互） */}
        {allItems.length > 0 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              padding: '2px 4px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12.5 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={allItems.length > 0 && selectedIds.length === allItems.length}
                  onChange={toggleAllVisible}
                />
                <span>
                  {selectedIds.length > 0
                    ? `已勾选 ${selectedIds.length} / ${allItems.length} 张照片`
                    : `全选当前视图 (${allItems.length} 张)`}
                </span>
              </label>
            </div>

            {selectedIds.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 30, fontSize: 12 }}
                  onClick={() =>
                    onOpenRenameForAssets(selectedIds, `时间线已选 (${selectedIds.length} 张)`)
                  }
                >
                  <Tag size={13} />
                  批量按规则重命名 ({selectedIds.length})
                </button>
                <select
                  value={targetNodeId}
                  onChange={(e) => setTargetNodeId(e.target.value)}
                  style={{ height: 30, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12 }}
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
                  }}
                >
                  <FolderInput size={13} />
                  归入所选分类
                </button>
              </div>
            )}
          </div>
        )}

        {groups.length === 0 ? (
          <div className="empty-state" style={{ background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0' }}>
            <Calendar size={36} color="#94a3b8" />
            <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>没有符合当前筛选条件的照片</div>
            <div style={{ fontSize: 12.5, color: '#64748b' }}>
              可尝试点击上方「重置」清空筛选条件，或添加本地文件夹扫描导入照片。
            </div>
            {(filter.device ||
              filter.sourceId ||
              filter.mediaKind !== 'all' ||
              filter.personIds.length > 0 ||
              filter.cities.length > 0 ||
              filter.themes.length > 0 ||
              filter.year !== 'all') && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onChangeFilter(EMPTY_GALLERY_FILTER)}
              >
                清除全部筛选条件
              </button>
            )}
          </div>
        ) : (
          groups.map((group) => {
            const allGroupChecked =
              group.items.length > 0 && group.items.every((i) => selectedSet.has(i.id));
            return (
              <section key={group.year_month} className="timeline-group">
                <h3 className="timeline-group-title">
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={allGroupChecked}
                      onChange={() => toggleGroup(group.items)}
                    />
                    <span className="timeline-date-badge">{group.label}</span>
                  </label>
                  <span className="pill-count">{group.count} 张</span>
                </h3>
                <div
                  className="photo-grid"
                  style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${thumbSize}px, 1fr))` }}
                >
                  {group.items.map((item) => (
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
            );
          })
        )}
      </div>

      {/* 右侧时间轴年份跳转条（参考夸克网盘截图1） */}
      {yearsList.length > 0 && (
        <aside className="year-scrubber-rail" title="按年份快速定位筛选">
          <button
            type="button"
            className={`year-rail-btn ${filter.year === 'all' ? 'active' : ''}`}
            onClick={() => onChangeFilter({ ...filter, year: 'all' })}
          >
            全部
          </button>
          {yearsList.map((yr) => (
            <button
              key={yr}
              type="button"
              className={`year-rail-btn ${filter.year === yr ? 'active' : ''}`}
              onClick={() => onChangeFilter({ ...filter, year: filter.year === yr ? 'all' : yr })}
            >
              {yr}
            </button>
          ))}
        </aside>
      )}
    </div>
  );
}
