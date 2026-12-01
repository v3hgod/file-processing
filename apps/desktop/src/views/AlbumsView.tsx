import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  FolderInput,
  FolderPlus,
  Image as ImageIcon,
  Images,
  Lock,
  MapPin,
  Plus,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Unlock,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { api, buildThumbUrl } from '../api/client';
import { EMPTY_GALLERY_FILTER, GalleryFilterBar } from '../components/GalleryFilterBar';
import { PhotoCard } from '../components/PhotoCard';
import type {
  AlbumItem,
  AlbumThemeItem,
  AssetItem,
  GalleryFacets,
  GalleryFilterState,
  PersonItem,
  SmartCollection,
} from '../types/api';

interface AlbumsViewProps {
  albums: AlbumItem[];
  people?: PersonItem[];
  albumThemes: AlbumThemeItem[];
  facets: GalleryFacets | null;
  query?: string;
  selectedAlbumId: string | null;
  albumAssets: AssetItem[];
  onSelectAlbum: (albumId: string | null) => void;
  onCreateAlbum: (title: string, themeCategory: string) => Promise<void>;
  onReclusterAlbums: () => Promise<void>;
  reclusterSummary?: { albums_created: number; assets_grouped: number } | null;
  onOpenRenameAlbum?: (albumId: string, title: string) => void;
  onOpenRenameAssets?: (assetIds: string[], scopeLabel: string) => void;
  onOpenOrganizeAlbum?: (albumId: string, tab: 'organize' | 'smart') => void;
  onRefreshLibrary: () => Promise<void>;
  onRefreshAlbumAssets: () => Promise<void>;
  onOpenAsset: (asset: AssetItem, sequence: AssetItem[]) => void;
}

const ALBUM_TYPE_LABELS: Record<string, string> = {
  event_auto: '事件回忆',
  folder_inherited: '原文件夹',
  virtual_curated: '个人精选',
};

function formatShortDateZh(iso: string | null): string {
  if (!iso || iso.length < 10) return '';
  return `${iso.slice(0, 4)}年${Number(iso.slice(5, 7))}月${Number(iso.slice(8, 10))}日`;
}

export function AlbumsView({
  albums,
  people = [],
  albumThemes,
  facets,
  query = '',
  selectedAlbumId,
  albumAssets,
  onSelectAlbum,
  onCreateAlbum,
  onReclusterAlbums,
  reclusterSummary,
  onOpenRenameAlbum,
  onOpenRenameAssets,
  onOpenOrganizeAlbum,
  onRefreshLibrary,
  onRefreshAlbumAssets,
  onOpenAsset,
}: AlbumsViewProps) {
  const [creating, setCreating] = useState(false);
  const [reclustering, setReclustering] = useState(false);
  const [title, setTitle] = useState('');
  const [newAlbumTheme, setNewAlbumTheme] = useState('事件主题');
  const [albumTypeFilter, setAlbumTypeFilter] = useState<string>('all');
  const [themeFilter, setThemeFilter] = useState<string>('all');
  const [albumYearFilter, setAlbumYearFilter] = useState<string>('all');

  const [addingTheme, setAddingTheme] = useState(false);
  const [themeNameInput, setThemeNameInput] = useState('');

  // 手动往图集添加照片弹窗
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerItems, setPickerItems] = useState<AssetItem[]>([]);
  const [pickerChecked, setPickerChecked] = useState<string[]>([]);

  const [activeSmartCol, setActiveSmartCol] = useState<SmartCollection | null>(null);
  const [smartAssets, setSmartAssets] = useState<AssetItem[]>([]);
  const [smartLoading, setSmartLoading] = useState(false);
  const [thumbSize, setThumbSize] = useState(154);

  const [galleryFilter, setGalleryFilter] = useState<GalleryFilterState>(EMPTY_GALLERY_FILTER);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [moveTargetAlbumId, setMoveTargetAlbumId] = useState('');
  const [targetPersonId, setTargetPersonId] = useState('');
  const [detailNotice, setDetailNotice] = useState<string | null>(null);

  const activeAlbum = albums.find((a) => a.id === selectedAlbumId) ?? null;

  useEffect(() => {
    setMoveTargetAlbumId('');
    setTargetPersonId('');
    setDetailNotice(null);
  }, [selectedAlbumId]);

  useEffect(() => {
    if (!pickerOpen) return;
    const t = setTimeout(() => {
      void api
        .listAssets({ q: pickerQuery.trim() || undefined, triage_status: 'all', limit: 120 })
        .then((res) => setPickerItems(res.items));
    }, 120);
    return () => clearTimeout(t);
  }, [pickerOpen, pickerQuery]);

  const openSmartCollection = async (col: SmartCollection) => {
    const initialFilter: GalleryFilterState = {
      ...EMPTY_GALLERY_FILTER,
      mediaKind: col.filter.media_kind || 'all',
      themes: col.filter.themes || [],
    };
    setActiveSmartCol(col);
    setGalleryFilter(initialFilter);
    setSelectedIds([]);
  };

  // 每当智能主题合集或其内部夸克筛选条件变化时，实时向后端请求最新筛选照片
  useEffect(() => {
    if (!activeSmartCol) return;
    setSmartLoading(true);
    void api
      .search({
        dominant_subject:
          galleryFilter.mediaKind === activeSmartCol.filter.media_kind &&
          galleryFilter.themes.length === (activeSmartCol.filter.themes?.length || 0)
            ? activeSmartCol.filter.dominant_subject
            : undefined,
        media_kind: galleryFilter.mediaKind !== 'all' ? galleryFilter.mediaKind : undefined,
        source_id: galleryFilter.sourceId || undefined,
        device: galleryFilter.device || undefined,
        person_ids: galleryFilter.personIds.length ? galleryFilter.personIds : undefined,
        cities: galleryFilter.cities.length ? galleryFilter.cities : undefined,
        themes: galleryFilter.themes.length ? galleryFilter.themes : undefined,
        year: galleryFilter.year !== 'all' ? galleryFilter.year : undefined,
        triage_status: 'all',
        limit: 300,
      })
      .then((res) => setSmartAssets(res.items))
      .finally(() => setSmartLoading(false));
  }, [activeSmartCol, galleryFilter]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // 1. 苹果风格「智能主题回忆」详情视图 + 夸克筛选条
  if (activeSmartCol) {
    const selectedSet = new Set(selectedIds);
    return (
      <div className="scroll-view photos-albums" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setActiveSmartCol(null);
                setSelectedIds([]);
              }}
            >
              <ArrowLeft size={15} />
              返回相册精选
            </button>
            <div>
              <div style={{ fontSize: 17, fontWeight: 800 }}>{activeSmartCol.title}</div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                {activeSmartCol.subtitle} · 命中 {smartAssets.length} 张照片
              </div>
            </div>
          </div>

          {onOpenRenameAssets && smartAssets.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                onOpenRenameAssets(
                  selectedIds.length > 0 ? selectedIds : smartAssets.map((a) => a.id),
                  selectedIds.length > 0
                    ? `主题「${activeSmartCol.title}」已选 (${selectedIds.length} 张)`
                    : `主题「${activeSmartCol.title}」(${smartAssets.length} 张)`,
                )
              }
            >
              <Tag size={14} />
              {selectedIds.length > 0 ? `重命名选中 (${selectedIds.length})` : '一键按规则重命名本主题'}
            </button>
          )}
        </div>

        <GalleryFilterBar
          facets={facets}
          filter={galleryFilter}
          onChangeFilter={setGalleryFilter}
          thumbSize={thumbSize}
          onThumbSizeChange={setThumbSize}
        />

        {smartLoading ? (
          <div className="empty-state">正在筛选符合条件的高光瞬间...</div>
        ) : smartAssets.length === 0 ? (
          <div className="empty-state" style={{ background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0' }}>
            当前组合条件下暂无照片，可点击上方「重置」恢复查看。
          </div>
        ) : (
          <div
            className="photo-grid"
            style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${thumbSize}px, 1fr))` }}
          >
            {smartAssets.map((item) => (
              <PhotoCard
                key={item.id}
                asset={item}
                selectable
                checked={selectedSet.has(item.id)}
                onToggleCheck={toggleSelect}
                onSelect={(asset) => onOpenAsset(asset, smartAssets)}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  // 2. 普通/事件图集详情页
  if (activeAlbum) {
    const selectedSet = new Set(selectedIds);
    const existingSet = new Set(albumAssets.map((a) => a.id));
    return (
      <div className="scroll-view photos-albums" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="button"
              className="btn"
              onClick={() => {
                onSelectAlbum(null);
                setSelectedIds([]);
              }}
            >
              <ArrowLeft size={15} />
              返回全部图集
            </button>
            <div>
              <div style={{ fontSize: 17, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{activeAlbum.title}</span>
                {activeAlbum.is_locked && (
                  <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: '#fffbeb', color: '#b45309' }}>
                    🔒 已锁定
                  </span>
                )}
              </div>
              <div style={{ fontSize: 12, color: '#6e6e73', display: 'flex', gap: 8, alignItems: 'center', marginTop: 2 }}>
                <span>{activeAlbum.theme_category || ALBUM_TYPE_LABELS[activeAlbum.album_type] || '事件主题'}</span>
                <span>·</span>
                <span>{albumAssets.length} 张照片</span>
                {activeAlbum.location_summary && <span>· {activeAlbum.location_summary}</span>}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <select
              disabled={activeAlbum.is_locked}
              value={activeAlbum.theme_category || '事件主题'}
              onChange={async (e) => {
                await api.updateAlbum(activeAlbum.id, { theme_category: e.target.value });
                await onRefreshLibrary();
              }}
              title={activeAlbum.is_locked ? '图集已锁定（只新增不调整），解锁后可切换主题' : '调整此图集的主题分类'}
              style={{ height: 34, borderRadius: 999, border: '1px solid rgba(0,0,0,0.1)', padding: '0 10px', fontSize: 12, opacity: activeAlbum.is_locked ? 0.6 : 1 }}
            >
              {albumThemes.map((th) => (
                <option key={th.id} value={th.name}>
                  {th.icon} {th.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              className={`btn ${activeAlbum.is_locked ? 'btn-subtle-warm' : ''}`}
              onClick={async () => {
                await api.updateAlbum(activeAlbum.id, { is_locked: !activeAlbum.is_locked });
                await onRefreshLibrary();
              }}
              title={activeAlbum.is_locked ? '图集已锁定（只新增不删减、不调整），点击解锁' : '锁定图集（锁定后只可新增照片，不可删除、改属性或移出照片）'}
            >
              {activeAlbum.is_locked ? <Lock size={14} /> : <Unlock size={14} />}
              {activeAlbum.is_locked ? '已锁定 · 只新增' : '锁定图集'}
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => {
                setPickerChecked([]);
                setPickerQuery('');
                setPickerOpen(true);
              }}
            >
              <FolderPlus size={14} />
              手动添加照片
            </button>

            {onOpenOrganizeAlbum && (
              <button
                type="button"
                className="btn"
                onClick={() => onOpenOrganizeAlbum(activeAlbum.id, 'organize')}
                title="单独一键整理导出本图集或为其智能识别匹配新照片"
              >
                <Wand2 size={14} />
                单独整理 / 智能入集
              </button>
            )}

            <div className="gf-zoom-box">
              <input
                type="range"
                min={100}
                max={220}
                step={8}
                value={thumbSize}
                onChange={(e) => setThumbSize(Number(e.target.value))}
              />
            </div>

            {selectedIds.length === 1 && (
              <button
                type="button"
                className="btn btn-subtle-warm"
                onClick={async () => {
                  await api.updateAlbum(activeAlbum.id, { cover_asset_id: selectedIds[0] });
                  setDetailNotice(`已将选中照片设为图集「${activeAlbum.title}」封面。`);
                  setSelectedIds([]);
                  await onRefreshLibrary();
                }}
              >
                <ImageIcon size={14} />
                设为图集封面
              </button>
            )}

            {selectedIds.length > 0 && albums.filter((a) => a.id !== activeAlbum.id).length > 0 && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <select
                  value={moveTargetAlbumId}
                  onChange={(e) => setMoveTargetAlbumId(e.target.value)}
                  style={{ height: 32, borderRadius: 8, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12, maxWidth: 150 }}
                >
                  <option value="">移动到其他图集...</option>
                  {albums
                    .filter((a) => a.id !== activeAlbum.id)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.is_locked ? '🔒 ' : ''}{a.title} ({a.asset_count})
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="btn"
                  disabled={!moveTargetAlbumId}
                  onClick={async () => {
                    const dest = albums.find((a) => a.id === moveTargetAlbumId);
                    await api.addAssetsToAlbum(moveTargetAlbumId, selectedIds);
                    if (!activeAlbum.is_locked) {
                      const rem = await api.removeAssetsFromAlbum(activeAlbum.id, selectedIds);
                      setDetailNotice(
                        `已移动 ${rem.removed} 张照片到图集「${dest?.title || '目标图集'}」${rem.skipped_locked ? `（其中 ${rem.skipped_locked} 张因自身锁定仍保留）` : ''}。`,
                      );
                    } else {
                      setDetailNotice(
                        `已将 ${selectedIds.length} 张照片添加至「${dest?.title || '目标图集'}」（当前图集已锁定，按规则仅新增不删减）。`,
                      );
                    }
                    setSelectedIds([]);
                    await Promise.all([onRefreshAlbumAssets(), onRefreshLibrary()]);
                  }}
                >
                  <FolderInput size={14} />
                  {activeAlbum.is_locked ? '复制到图集' : '移到图集'}
                </button>
              </div>
            )}

            {selectedIds.length > 0 && people.length > 0 && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <select
                  value={targetPersonId}
                  onChange={(e) => setTargetPersonId(e.target.value)}
                  style={{ height: 32, borderRadius: 8, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12, maxWidth: 145 }}
                >
                  <option value="">归入人像...</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name || p.display_label} ({p.asset_count})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn"
                  disabled={!targetPersonId}
                  onClick={async () => {
                    const res = await api.moveAssetsToPerson(selectedIds, targetPersonId);
                    const p = people.find((it) => it.id === targetPersonId);
                    setDetailNotice(`已将 ${res.added + res.moved} 张照片归入人像「${p?.name || p?.display_label || '人物'}」。`);
                    setSelectedIds([]);
                    await onRefreshLibrary();
                  }}
                >
                  <Users size={14} />
                  移到人像
                </button>
              </div>
            )}

            {selectedIds.length > 0 && !activeAlbum.is_locked && (
              <button
                type="button"
                className="btn btn-amber"
                onClick={async () => {
                  const res = await api.removeAssetsFromAlbum(activeAlbum.id, selectedIds);
                  if (res.skipped_locked && res.skipped_locked > 0) {
                    window.alert(`已移出 ${res.removed} 张照片；其中 ${res.skipped_locked} 张因自身已锁定而保持保留。`);
                  }
                  setSelectedIds([]);
                  await Promise.all([onRefreshAlbumAssets(), onRefreshLibrary()]);
                }}
              >
                <Trash2 size={14} />
                移出图集 ({selectedIds.length})
              </button>
            )}

            {onOpenRenameAlbum && albumAssets.length > 0 && !activeAlbum.is_locked && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  if (selectedIds.length > 0 && onOpenRenameAssets) {
                    onOpenRenameAssets(selectedIds, `图集「${activeAlbum.title}」已选 (${selectedIds.length} 张)`);
                  } else {
                    onOpenRenameAlbum(activeAlbum.id, activeAlbum.title);
                  }
                }}
              >
                <Tag size={14} />
                {selectedIds.length > 0 ? `重命名选中 (${selectedIds.length})` : '按规则重命名本图集'}
              </button>
            )}

            <button
              type="button"
              className="btn btn-danger"
              disabled={activeAlbum.is_locked}
              title={activeAlbum.is_locked ? '图集已锁定（只新增不删减），请先点击「已锁定」解锁后再删除' : '删除此图集分类（仅移除图集分组，不删除磁盘原图）'}
              onClick={async () => {
                if (!window.confirm(`确定要删除图集「${activeAlbum.title}」吗？\n（仅删除图集索引，不会删除磁盘上的原始照片）`)) return;
                await api.deleteAlbum(activeAlbum.id);
                onSelectAlbum(null);
                await onRefreshLibrary();
              }}
            >
              <Trash2 size={14} />
              删除图集
            </button>
          </div>
        </div>

        {detailNotice && (
          <div
            style={{
              background: '#ecfdf5',
              border: '1px solid #a7f3d0',
              borderRadius: 12,
              padding: '8px 14px',
              fontSize: 12.5,
              color: '#065f46',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <span>{detailNotice}</span>
            <button type="button" className="btn" style={{ height: 24, fontSize: 11 }} onClick={() => setDetailNotice(null)}>
              关闭
            </button>
          </div>
        )}

        <div
          className="photo-grid"
          style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${thumbSize}px, 1fr))` }}
        >
          {albumAssets.map((item) => {
            const isCover = activeAlbum.cover_asset_id === item.id;
            return (
              <div key={item.id} style={{ position: 'relative' }}>
                <PhotoCard
                  asset={item}
                  selectable
                  checked={selectedSet.has(item.id)}
                  onToggleCheck={toggleSelect}
                  onSelect={(asset) => onOpenAsset(asset, albumAssets)}
                />
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await api.updateAlbum(activeAlbum.id, { cover_asset_id: item.id });
                    setDetailNotice(`已将「${item.file_name}」设为图集封面。`);
                    await onRefreshLibrary();
                  }}
                  title="将此照片设为本图集封面展示图"
                  style={{
                    position: 'absolute',
                    bottom: 8,
                    right: 8,
                    zIndex: 4,
                    border: 'none',
                    borderRadius: 999,
                    padding: '3px 8px',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: isCover ? '#059669' : 'rgba(15, 23, 42, 0.72)',
                    color: '#ffffff',
                  }}
                >
                  {isCover ? '当前封面' : '设为封面'}
                </button>
              </div>
            );
          })}
        </div>

        {/* 手动往本图集添加照片弹窗 */}
        {pickerOpen && (
          <div className="modal-backdrop" onClick={() => setPickerOpen(false)}>
            <div
              className="modal-dialog"
              style={{ width: 'min(780px, 95vw)', maxHeight: '85vh', gap: 12 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ fontSize: 16 }}>向图集「{activeAlbum.title}」手动添加照片</strong>
                  <div style={{ fontSize: 12, color: '#6e6e73', marginTop: 2 }}>
                    从全部图库中搜索或勾选任意照片加入当前图集（已在本图集内的照片已自动标记）
                  </div>
                </div>
                <button type="button" onClick={() => setPickerOpen(false)} style={{ border: 'none', background: 'transparent', cursor: 'pointer' }}>
                  <X size={18} />
                </button>
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <Search size={15} color="#6e6e73" />
                <input
                  autoFocus
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="搜索文件名、标签、地点或场景关键词..."
                  style={{ flex: 1, height: 34, borderRadius: 9, border: '1px solid rgba(0,0,0,0.14)', padding: '0 10px' }}
                />
              </div>

              <div
                style={{
                  flex: 1,
                  minHeight: 260,
                  overflowY: 'auto',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(105px, 1fr))',
                  gap: 8,
                  padding: 4,
                }}
              >
                {pickerItems.map((it) => {
                  const alreadyIn = existingSet.has(it.id);
                  const checked = pickerChecked.includes(it.id);
                  return (
                    <div
                      key={it.id}
                      onClick={() => {
                        if (alreadyIn) return;
                        setPickerChecked((prev) =>
                          prev.includes(it.id) ? prev.filter((x) => x !== it.id) : [...prev, it.id],
                        );
                      }}
                      style={{
                        position: 'relative',
                        aspectRatio: '1',
                        borderRadius: 10,
                        overflow: 'hidden',
                        opacity: alreadyIn ? 0.55 : 1,
                        border: checked ? '2.5px solid #0071e3' : '1px solid rgba(0,0,0,0.1)',
                        cursor: alreadyIn ? 'default' : 'pointer',
                      }}
                    >
                      <img src={buildThumbUrl(it.id)} alt={it.file_name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      <span
                        style={{
                          position: 'absolute',
                          bottom: 0,
                          left: 0,
                          right: 0,
                          fontSize: 10,
                          padding: '2px 4px',
                          background: 'rgba(0,0,0,0.58)',
                          color: '#fff',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {alreadyIn ? '已在图集 · ' : ''}
                        {it.file_name}
                      </span>
                      {!alreadyIn && (
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          style={{ position: 'absolute', top: 5, right: 5, margin: 0 }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 10, borderTop: '1px solid rgba(0,0,0,0.06)' }}>
                <span style={{ fontSize: 12.5, color: '#6e6e73' }}>已选中 {pickerChecked.length} 张新照片</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn" onClick={() => setPickerOpen(false)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={pickerChecked.length === 0}
                    onClick={async () => {
                      await api.addAssetsToAlbum(activeAlbum.id, pickerChecked);
                      setPickerOpen(false);
                      await Promise.all([onRefreshAlbumAssets(), onRefreshLibrary()]);
                    }}
                  >
                    确认添加到本图集 ({pickerChecked.length})
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  const cleanQuery = query.trim().toLowerCase();
  const filteredAlbums = albums.filter((al) => {
    if (albumTypeFilter !== 'all' && al.album_type !== albumTypeFilter) return false;
    if (themeFilter !== 'all' && (al.theme_category || '事件主题') !== themeFilter) return false;
    if (albumYearFilter !== 'all') {
      const y = (al.start_at || al.end_at || '').slice(0, 4);
      if (y !== albumYearFilter) return false;
    }
    if (cleanQuery) {
      const hay = `${al.title} ${al.theme_category || ''} ${al.location_summary || ''} ${al.description || ''}`.toLowerCase();
      if (!hay.includes(cleanQuery)) return false;
    }
    return true;
  });

  const smartCollections = facets?.smart_collections ?? [];
  const albumYears = facets?.years ?? [];

  return (
    <div className="scroll-view photos-albums" style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* 苹果相册风格：主题精选与智能回忆 */}
      {/* 事件相册与文件夹图集筛选 */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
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
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>
              我的相册 ({filteredAlbums.length})
            </h2>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div className="date-segmented-bar">
              {(
                [
                  ['all', '全部来源'],
                  ['event_auto', '事件回忆'],
                  ['folder_inherited', '原文件夹'],
                  ['virtual_curated', '个人精选'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`date-seg-btn ${albumTypeFilter === val ? 'active' : ''}`}
                  onClick={() => setAlbumTypeFilter(val)}
                >
                  {label}
                </button>
              ))}
            </div>

            {onOpenOrganizeAlbum && (
              <button
                type="button"
                className="btn"
                onClick={() => onOpenOrganizeAlbum('', 'smart')}
                title="按场景主题智能匹配并将相关照片一键收录进图集（如：家庭旅行、海边度假）"
              >
                <Wand2 size={14} />
                场景智能入集
              </button>
            )}

            <button
              type="button"
              className="btn"
              disabled={reclustering}
              onClick={async () => {
                setReclustering(true);
                try {
                  await onReclusterAlbums();
                } finally {
                  setReclustering(false);
                }
              }}
              title="按地级市与时间自动重新聚合并精简碎片相册"
            >
              <Sparkles size={15} />
              {reclustering ? '正在重聚类...' : '时空重聚类'}
            </button>
            {reclusterSummary && (
              <span
                style={{
                  fontSize: 12,
                  color: '#047857',
                  background: '#ecfdf5',
                  border: '1px solid #a7f3d0',
                  padding: '4px 10px',
                  borderRadius: 999,
                  fontWeight: 600,
                }}
              >
                已聚合 {reclusterSummary.albums_created} 个事件图集 · 覆盖 {reclusterSummary.assets_grouped} 张照片
              </span>
            )}
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              <Plus size={15} />
              新建精选集
            </button>
          </div>
        </div>

        {/* 图集主题分类栏 + 新增自定义主题 + 年份快捷筛选 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="date-ribbon">
            <span className="date-ribbon-label">图集主题</span>
            <button
              type="button"
              className={`date-pill ${themeFilter === 'all' ? 'active' : ''}`}
              onClick={() => setThemeFilter('all')}
            >
              全部主题
            </button>
            {albumThemes.map((th) => (
              <button
                key={th.id}
                type="button"
                className={`date-pill ${themeFilter === th.name ? 'active' : ''}`}
                onClick={() => setThemeFilter(themeFilter === th.name ? 'all' : th.name)}
              >
                {th.icon} {th.name}
                {!th.is_system && (
                  <span
                    style={{ marginLeft: 5, opacity: 0.7 }}
                    onClick={async (e) => {
                      e.stopPropagation();
                      await api.deleteAlbumTheme(th.id);
                      if (themeFilter === th.name) setThemeFilter('all');
                      await onRefreshLibrary();
                    }}
                    title="删除自定义主题"
                  >
                    ×
                  </span>
                )}
              </button>
            ))}
            <button
              type="button"
              className="date-pill"
              style={{ borderStyle: 'dashed', color: '#0071e3' }}
              onClick={() => setAddingTheme((v) => !v)}
            >
              + 新增主题
            </button>

            {albumYears.length > 0 && (
              <>
                <span className="date-ribbon-divider" />
                <span className="date-ribbon-label">年份</span>
                <button
                  type="button"
                  className={`date-pill ${albumYearFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setAlbumYearFilter('all')}
                >
                  全部
                </button>
                {albumYears.map((y) => (
                  <button
                    key={y}
                    type="button"
                    className={`date-pill ${albumYearFilter === y ? 'active' : ''}`}
                    onClick={() => setAlbumYearFilter(albumYearFilter === y ? 'all' : y)}
                  >
                    {y} 年
                  </button>
                ))}
              </>
            )}
          </div>

          {addingTheme && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', background: '#fff', padding: '8px 12px', borderRadius: 12, border: '1px solid rgba(0,113,227,0.25)' }}>
              <input
                autoFocus
                value={themeNameInput}
                onChange={(e) => setThemeNameInput(e.target.value)}
                placeholder="输入新图集主题，如：家族纪念、毕业岁月、建筑美学..."
                style={{ flex: 1, height: 32, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px', fontSize: 12.5 }}
              />
              <button type="button" className="btn" style={{ height: 32 }} onClick={() => setAddingTheme(false)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ height: 32 }}
                onClick={async () => {
                  if (!themeNameInput.trim()) return;
                  await api.createAlbumTheme(themeNameInput.trim(), '📂');
                  setThemeFilter(themeNameInput.trim());
                  setThemeNameInput('');
                  setAddingTheme(false);
                  await onRefreshLibrary();
                }}
              >
                确认新增主题
              </button>
            </div>
          )}
        </div>

        {creating && (
          <div
            style={{
              background: '#fff',
              border: '1px solid #cbd5e1',
              borderRadius: 12,
              padding: 14,
              display: 'flex',
              gap: 10,
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入相册图集名称，例如：2026 年度精选、家庭旅行、猫咪日常..."
              style={{
                flex: 1,
                minWidth: 220,
                height: 36,
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                padding: '0 10px',
              }}
            />
            <select
              value={newAlbumTheme}
              onChange={(e) => setNewAlbumTheme(e.target.value)}
              style={{ height: 36, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px' }}
            >
              {albumThemes.map((th) => (
                <option key={th.id} value={th.name}>
                  {th.icon} {th.name}
                </option>
              ))}
            </select>
            <button type="button" className="btn" onClick={() => setCreating(false)}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                if (!title.trim()) return;
                await onCreateAlbum(title.trim(), newAlbumTheme);
                setTitle('');
                setCreating(false);
              }}
            >
              保存
            </button>
          </div>
        )}

        {filteredAlbums.length === 0 ? (
          <div className="empty-state" style={{ background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0' }}>
            <Images size={36} color="#94a3b8" />
            <div style={{ fontWeight: 600 }}>暂无符合条件的图集</div>
            <div style={{ fontSize: 13 }}>
              扫描包含照片的文件夹并点击「时空重聚类」，将自动按事件和时间地点生成相册图集。
            </div>
          </div>
        ) : (
          <div className="cards-grid">
            {filteredAlbums.map((album) => (
              <div key={album.id} className="album-card" tabIndex={0} role="button" aria-label={album.title}
                onClick={() => onSelectAlbum(album.id)} onKeyDown={(event) => {
                  if (event.currentTarget === event.target && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    onSelectAlbum(album.id);
                  }
                }}>
                <div style={{ position: 'relative' }}>
                  {album.cover_asset_id ? (
                    <img
                      className="album-cover"
                      src={buildThumbUrl(album.cover_asset_id)}
                      alt={album.title}
                    />
                  ) : (
                    <div
                      className="album-cover"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <Images size={32} color="#94a3b8" />
                    </div>
                  )}
                  <button
                    type="button"
                    title={album.is_locked ? '图集已锁定，只新增不删减；解锁后可删除' : '删除此图集（不删磁盘原图）'}
                    onClick={async (e) => {
                      e.stopPropagation();
                      if (album.is_locked) {
                        window.alert(`图集「${album.title}」已锁定（只新增不删减、不调整），请进入图集解锁后再删除。`);
                        return;
                      }
                      if (!window.confirm(`确定要删除图集「${album.title}」吗？\n（仅删除图集索引，不会删除磁盘上的原始照片）`)) {
                        return;
                      }
                      await api.deleteAlbum(album.id);
                      await onRefreshLibrary();
                    }}
                    style={{
                      position: 'absolute',
                      top: 8,
                      left: 8,
                      width: 28,
                      height: 28,
                      borderRadius: 999,
                      border: 'none',
                      background: album.is_locked ? 'rgba(15, 23, 42, 0.45)' : 'rgba(220, 38, 38, 0.86)',
                      color: '#fff',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: album.is_locked ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                  <span
                    style={{
                      position: 'absolute',
                      top: 8,
                      right: 8,
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: 'rgba(15, 23, 42, 0.68)',
                      color: '#fff',
                    }}
                  >
                    {album.asset_count} 张
                  </span>
                </div>

                <div className="album-body">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <div style={{ fontWeight: 700, fontSize: 14, color: '#1d1d1f' }}>
                      {album.is_locked ? '🔒 ' : ''}
                      {album.title}
                    </div>
                    <span
                      style={{
                        fontSize: 10.5,
                        padding: '2px 7px',
                        borderRadius: 999,
                        background: '#eef6ff',
                        color: '#0071e3',
                        fontWeight: 600,
                        flexShrink: 0,
                      }}
                    >
                      {album.theme_category || ALBUM_TYPE_LABELS[album.album_type] || '事件主题'}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: '#6e6e73', marginTop: 5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {album.start_at && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <Calendar size={11} />
                        {formatShortDateZh(album.start_at)}
                      </span>
                    )}
                    {album.location_summary && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <MapPin size={11} />
                        {album.location_summary}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {smartCollections.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>精选回忆与智能主题</h2>
              <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 3 }}>
                融合苹果相册精选集与夸克多维智能找图，自动聚合人像、旅行、自然风景与美食宠物主题
              </div>
            </div>
          </div>

          <div className="smart-memories-grid">
            {smartCollections.map((col) => (
              <div
                key={col.id}
                className="smart-memory-card"
                onClick={() => void openSmartCollection(col)}
              >
                {col.cover_asset_ids.length >= 2 ? (
                  <div className="smart-memory-collage">
                    <img src={buildThumbUrl(col.cover_asset_ids[0])} alt={col.title} />
                    <img src={buildThumbUrl(col.cover_asset_ids[1])} alt="" />
                  </div>
                ) : col.cover_asset_ids.length === 1 ? (
                  <img
                    src={buildThumbUrl(col.cover_asset_ids[0])}
                    alt={col.title}
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : null}

                <div className="smart-memory-overlay">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <strong style={{ fontSize: 15.5 }}>{col.title}</strong>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: col.accent,
                        color: '#fff',
                      }}
                    >
                      {col.asset_count} 张
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, opacity: 0.9 }}>{col.subtitle}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

    </div>
  );
}
