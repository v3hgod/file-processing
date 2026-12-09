import { PlacesMap } from './PlacesMap';
import { prioritizeNames } from './nameSearch';
import { useCallback, useEffect, useState } from 'react';
import {
  ChevronRight,
  ArrowLeft,
  Check,
  CheckSquare,
  Edit3,
  Eye,
  EyeOff,
  FolderPlus,
  Image as ImageIcon,
  Lock,
  MapPin,
  Merge,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { api, buildFaceThumbUrl, buildThumbUrl } from '../api/client';
import { PhotoCard } from '../components/PhotoCard';
import type { AlbumItem, AssetItem, CountryPlaceStat, PersonItem, PlaceStat, SimilarPersonPair } from '../types/api';

interface PeopleViewProps {
  people: PersonItem[];
  albums?: AlbumItem[];
  query?: string;
  selectedPersonId: string | null;
  personAssets: AssetItem[];
  onSelectPerson: (personId: string | null) => void;
  onRenamePerson: (personId: string, name: string) => Promise<void>;
  onMergePeople: (sourceIds: string[], targetId: string) => Promise<void>;
  onHidePerson: (personId: string, isHidden?: boolean) => Promise<void>;
  onOpenRenamePerson?: (personId: string, label: string, count: number) => void;
  onOpenRenameAssets?: (assetIds: string[], scopeLabel: string) => void;
  onRefreshLibrary: () => Promise<void>;
  onOpenAsset: (asset: AssetItem) => void;
}

export function PeopleView({
  people,
  albums = [],
  query = '',
  selectedPersonId,
  personAssets,
  onSelectPerson,
  onRenamePerson,
  onMergePeople,
  onHidePerson,
  onOpenRenamePerson,
  onOpenRenameAssets,
  onRefreshLibrary,
  onOpenAsset,
}: PeopleViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [mergeSelected, setMergeSelected] = useState<string[]>([]);
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [targetPersonId, setTargetPersonId] = useState('');
  const [targetAlbumId, setTargetAlbumId] = useState('');
  const [detailNotice, setDetailNotice] = useState<string | null>(null);

  const [showHidden, setShowHidden] = useState(false);
  const [onlyFrequent, setOnlyFrequent] = useState(true);
  const [allPeopleWithHidden, setAllPeopleWithHidden] = useState<PersonItem[] | null>(null);
  const [hiddenCount, setHiddenCount] = useState(0);
  const [suggestions, setSuggestions] = useState<SimilarPersonPair[]>([]);
  const [reclustering, setReclustering] = useState(false);
  const [reclusterMsg, setReclusterMsg] = useState<string | null>(null);
  const [brokenFaces, setBrokenFaces] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setSelectedAssetIds([]);
    setTargetPersonId('');
    setTargetAlbumId('');
    setDetailNotice(null);
  }, [selectedPersonId]);

  const loadPeopleExtras = useCallback(async (withHidden: boolean) => {
    try {
      const [pplRes, sugRes] = await Promise.all([
        api.listPeople(withHidden),
        api.getPeopleMergeSuggestions(),
      ]);
      setHiddenCount(pplRes.hidden_count ?? 0);
      setAllPeopleWithHidden(withHidden ? pplRes.items : null);
      setSuggestions(sugRes.items);
    } catch {
      // ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    void loadPeopleExtras(showHidden);
  }, [loadPeopleExtras, showHidden, people.length]);

  const effectivePeople = showHidden && allPeopleWithHidden ? allPeopleWithHidden : people;
  const activePerson = effectivePeople.find((p) => p.id === selectedPersonId) ?? null;

  if (activePerson) {
    const personLabel = activePerson.name || activePerson.display_label;
    const allChecked =
      personAssets.length > 0 && selectedAssetIds.length === personAssets.length;
    const toggleAsset = (aid: string) => {
      setSelectedAssetIds((prev) =>
        prev.includes(aid) ? prev.filter((id) => id !== aid) : [...prev, aid],
      );
    };

    return (
      <div className="scroll-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
            padding: '12px 16px',
            boxShadow: 'var(--shadow-xs)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button type="button" className="btn" onClick={() => onSelectPerson(null)}>
              <ArrowLeft size={15} />
              返回人像墙
            </button>
            <div>
              <div style={{ fontSize: 16.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                {personLabel}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                当前人物图集共 {personAssets.length} 张照片 · 仅作用于此人物的批量命名与锁定保护
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {personAssets.length > 0 && (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  setSelectedAssetIds(allChecked ? [] : personAssets.map((a) => a.id))
                }
              >
                <CheckSquare size={14} />
                {allChecked ? '取消全选' : `全选本图集 (${personAssets.length})`}
              </button>
            )}
            {selectedAssetIds.length > 0 && (
              <>
                {selectedAssetIds.length === 1 && (
                  <button
                    type="button"
                    className="btn btn-subtle-warm"
                    onClick={async () => {
                      await api.setPersonCover(activePerson.id, { asset_id: selectedAssetIds[0] });
                      setDetailNotice(`已将选中照片设为「${personLabel}」的封面主图。`);
                      setSelectedAssetIds([]);
                      await onRefreshLibrary();
                    }}
                  >
                    <ImageIcon size={14} />
                    设为人物封面
                  </button>
                )}

                {effectivePeople.filter((p) => p.id !== activePerson.id && !p.is_hidden).length > 0 && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <select
                      value={targetPersonId}
                      onChange={(e) => setTargetPersonId(e.target.value)}
                      style={{ height: 32, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12, maxWidth: 150 }}
                    >
                      <option value="">移动到其他人像...</option>
                      {effectivePeople
                        .filter((p) => p.id !== activePerson.id && !p.is_hidden)
                        .map((p) => (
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
                        const res = await api.moveAssetsToPerson(selectedAssetIds, targetPersonId, activePerson.id);
                        const tp = effectivePeople.find((p) => p.id === targetPersonId);
                        setDetailNotice(
                          `已移动 ${res.moved + res.added} 张照片至「${tp?.name || tp?.display_label || '目标人物'}」${res.skipped_locked > 0 ? `（跳过 ${res.skipped_locked} 张锁定照片）` : ''}。`,
                        );
                        setSelectedAssetIds([]);
                        await onRefreshLibrary();
                      }}
                    >
                      <Users size={14} />
                      移到人像
                    </button>
                  </div>
                )}

                {albums.length > 0 && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <select
                      value={targetAlbumId}
                      onChange={(e) => setTargetAlbumId(e.target.value)}
                      style={{ height: 32, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12, maxWidth: 150 }}
                    >
                      <option value="">添加到图集...</option>
                      {albums.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.is_locked ? '🔒 ' : ''}{a.title} ({a.asset_count})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn"
                      disabled={!targetAlbumId}
                      onClick={async () => {
                        const res = await api.addAssetsToAlbum(targetAlbumId, selectedAssetIds);
                        const alb = albums.find((a) => a.id === targetAlbumId);
                        setDetailNotice(`已将 ${res.added} 张照片添加至图集「${alb?.title || '图集'}」。`);
                        setSelectedAssetIds([]);
                        await onRefreshLibrary();
                      }}
                    >
                      <FolderPlus size={14} />
                      加到图集
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    await api.batchToggleAssetLock(selectedAssetIds, true);
                    setSelectedAssetIds([]);
                    await onRefreshLibrary();
                  }}
                >
                  <Lock size={14} />
                  锁定所选 ({selectedAssetIds.length})
                </button>
                {onOpenRenameAssets && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() =>
                      onOpenRenameAssets(
                        selectedAssetIds,
                        `人像「${personLabel}」已选 (${selectedAssetIds.length} 张)`,
                      )
                    }
                  >
                    <Sparkles size={14} />
                    按规则命名所选 ({selectedAssetIds.length})
                  </button>
                )}
              </>
            )}
            {onOpenRenamePerson && personAssets.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  onOpenRenamePerson(activePerson.id, personLabel, personAssets.length)
                }
              >
                <Sparkles size={14} />
                按规则命名本人像 ({personAssets.length})
              </button>
            )}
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

        <div className="photo-grid">
          {personAssets.map((item) => {
            const isCurrentCover = activePerson.cover_asset_id === item.id;
            return (
              <div key={item.id} style={{ position: 'relative' }}>
                <PhotoCard
                  asset={item}
                  onSelect={onOpenAsset}
                  selectable
                  checked={selectedAssetIds.includes(item.id)}
                  onToggleCheck={toggleAsset}
                />
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await api.setPersonCover(activePerson.id, { asset_id: item.id });
                    setDetailNotice(`已将「${item.file_name}」设为「${personLabel}」封面主图。`);
                    await onRefreshLibrary();
                  }}
                  title="将此照片设为该人物主封面"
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
                    background: isCurrentCover ? '#059669' : 'rgba(15, 23, 42, 0.72)',
                    color: '#ffffff',
                  }}
                >
                  {isCurrentCover ? '当前封面' : '设为封面'}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (effectivePeople.length === 0 && hiddenCount === 0) {
    return (
      <div className="empty-state">
        <Users size={38} color="#94a3b8" />
        <div style={{ fontSize: 16, fontWeight: 700, color: '#0f172a' }}>暂无已聚类人物</div>
        <div style={{ maxWidth: 460, fontSize: 13, lineHeight: 1.6 }}>
          请先添加并扫描包含人像的照片，然后点击顶部「智能识别」按钮启动本地人脸检测与自动聚类。
        </div>
      </div>
    );
  }

  const cleanQ = query.trim().toLowerCase();
  const matches = effectivePeople.filter((person) => {
    if (showHidden) {
      if (!person.is_hidden) return false;
    } else if (onlyFrequent && !cleanQ && !person.name && person.asset_count < 2) {
      return false;
    }
    if (cleanQ) {
      return `${person.name || ''} ${person.display_label}`.toLowerCase().includes(cleanQ);
    }
    return true;
  });

  const displayPeople = prioritizeNames(matches, cleanQ, person => person.name || person.display_label);

  const handleSmartRecluster = async () => {
    setReclustering(true);
    setReclusterMsg(null);
    try {
      const res = await api.reclusterPeople();
      setReclusterMsg(
        res.merged_clusters > 0
          ? `智能重聚完成！已自动合并 ${res.merged_clusters} 组拆散的同一人（现有 ${res.total_people} 个纯净人物）`
          : `核对完成，当前无需自动合并高置信重复簇（可在下方查看疑似相似建议）`,
      );
      await onRefreshLibrary();
      await loadPeopleExtras(showHidden);
    } finally {
      setReclustering(false);
    }
  };

  const toggleSelectForMerge = (id: string) => {
    setMergeSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  return (
    <div className="scroll-view" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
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
          <h2 style={{ margin: 0, fontSize: 18 }}>
            {showHidden
              ? `已隐藏路人管理 (${displayPeople.length})`
              : `人像墙 (展示 ${displayPeople.length} / 总计 ${people.length})`}
          </h2>
          <div style={{ fontSize: 12.5, color: '#6e6e73', marginTop: 4 }}>
            {showHidden
              ? '误点击「隐藏路人」的人物或已命名人物均可在此点击「恢复显示」一键找回。'
              : '支持「智能合并同一人」、核对相似建议、勾选合并，或切换查看并恢复误隐藏路人。'}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {!showHidden && (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setOnlyFrequent((v) => !v)}
                title="隐藏只有 1 张人脸的背景路人噪点，只看多次出现的核心人物"
              >
                {onlyFrequent ? `仅核心人物（点击含单次路人 ${people.length}）` : '仅看常驻人物 (≥2张)'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={reclustering}
                onClick={() => void handleSmartRecluster()}
                title="自动将侧脸、逆光或早期拆散的高相似度人物（如 #33 与 #27）合并为同一人"
              >
                <Sparkles size={14} />
                {reclustering ? '正在智能合并...' : '✨ 智能合并重复人物'}
              </button>
            </>
          )}

          {(hiddenCount > 0 || showHidden) && (
            <button
              type="button"
              className={`btn ${showHidden ? 'btn-primary' : 'btn-subtle-warm'}`}
              onClick={() => {
                setMergeSelected([]);
                setShowHidden((v) => !v);
              }}
            >
              {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
              {showHidden ? '返回正常人像墙' : `查看已隐藏路人 (${hiddenCount})`}
            </button>
          )}

          {mergeSelected.length >= 2 && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                const [targetId, ...sourceIds] = mergeSelected;
                await onMergePeople(sourceIds, targetId);
                setMergeSelected([]);
                await loadPeopleExtras(showHidden);
              }}
            >
              <Merge size={15} />
              手动合并选中的 {mergeSelected.length} 个人物簇
            </button>
          )}
        </div>
      </div>

      {reclusterMsg && (
        <div
          style={{
            background: '#ecfdf5',
            border: '1px solid #a7f3d0',
            borderRadius: 12,
            padding: '10px 14px',
            fontSize: 13,
            color: '#065f46',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{reclusterMsg}</span>
          <button type="button" className="btn" style={{ height: 26, fontSize: 11.5 }} onClick={() => setReclusterMsg(null)}>
            关闭
          </button>
        </div>
      )}

      {!showHidden && suggestions.length > 0 && (
        <div
          style={{
            background: '#ffffff',
            border: '1px solid rgba(0, 113, 227, 0.22)',
            borderRadius: 14,
            padding: '12px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 700, color: '#1d1d1f' }}>
            🔍 发现 {suggestions.length} 组高相似度人物待核对（点击可合并同一人，防止侧脸/合影拆散）
          </div>
          <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 4 }}>
            {suggestions.slice(0, 8).map((s) => (
              <div
                key={`${s.target_id}-${s.source_id}`}
                style={{
                  minWidth: 270,
                  flexShrink: 0,
                  borderRadius: 12,
                  border: '1px solid rgba(0,0,0,0.08)',
                  background: '#f5f5f7',
                  padding: '10px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {s.target_cover_face_id && (
                      <img
                        src={buildFaceThumbUrl(s.target_cover_face_id)}
                        alt={s.target_label}
                        style={{ width: 38, height: 38, borderRadius: '50%', objectFit: 'cover' }}
                      />
                    )}
                    <span style={{ fontSize: 11.5, fontWeight: 700 }}>
                      {s.target_label} ({s.target_count})
                    </span>
                  </div>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#0071e3' }}>
                    {Math.round(s.similarity * 100)}%
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {s.source_cover_face_id && (
                      <img
                        src={buildFaceThumbUrl(s.source_cover_face_id)}
                        alt={s.source_label}
                        style={{ width: 38, height: 38, borderRadius: '50%', objectFit: 'cover' }}
                      />
                    )}
                    <span style={{ fontSize: 11.5, fontWeight: 700 }}>
                      {s.source_label} ({s.source_count})
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                    onClick={async () => {
                      await api.dismissPeopleMerge(s.target_id, s.source_id);
                      await loadPeopleExtras(showHidden);
                    }}
                  >
                    <X size={12} />
                    不同人
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ height: 26, fontSize: 11, padding: '0 10px' }}
                    onClick={async () => {
                      await onMergePeople([s.source_id], s.target_id);
                      await loadPeopleExtras(showHidden);
                    }}
                  >
                    <Merge size={12} />
                    合并为同人
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="cards-grid">
        {displayPeople.map((person) => {
          const isEditing = editingId === person.id;
          const isChecked = mergeSelected.includes(person.id);

          return (
            <div
              key={person.id}
              className="album-card"
              onClick={() => {
                if (!isEditing) onSelectPerson(person.id);
              }}
              style={{
                borderColor: isChecked ? '#2563eb' : undefined,
                boxShadow: isChecked ? '0 0 0 2px rgba(37,99,235,0.2)' : undefined,
              }}
            >
              <div
                style={{
                  position: 'relative',
                  height: 168,
                  background: '#eef2f7',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {(() => {
                  const coverKey = person.cover_asset_id
                    ? `asset:${person.cover_asset_id}`
                    : person.cover_face_id
                      ? `face:${person.cover_face_id}`
                      : null;
                  const coverUrl = person.cover_asset_id
                    ? buildThumbUrl(person.cover_asset_id)
                    : person.cover_face_id
                      ? buildFaceThumbUrl(person.cover_face_id)
                      : null;
                  if (coverKey && coverUrl && !brokenFaces[coverKey]) {
                    return (
                      <img
                        src={coverUrl}
                        alt={person.name || person.display_label}
                        loading="lazy"
                        decoding="async"
                        onError={() => {
                          setBrokenFaces((prev) => ({ ...prev, [coverKey]: true }));
                        }}
                        style={{
                          width: 112,
                          height: 112,
                          borderRadius: '50%',
                          objectFit: 'cover',
                          border: '3px solid #fff',
                          boxShadow: '0 4px 14px rgba(15,23,42,0.12)',
                        }}
                      />
                    );
                  }
                  return <Users size={42} color="#94a3b8" />;
                })()}

                <input
                  type="checkbox"
                  checked={isChecked}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => toggleSelectForMerge(person.id)}
                  title="勾选以合并人物簇"
                  style={{ position: 'absolute', top: 10, left: 10, width: 16, height: 16 }}
                />

                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await onHidePerson(person.id, !person.is_hidden);
                    await loadPeopleExtras(showHidden);
                  }}
                  title={person.is_hidden ? '恢复显示至人像墙' : '隐藏路人'}
                  style={{
                    position: 'absolute',
                    top: 8,
                    right: 8,
                    border: 'none',
                    background: person.is_hidden ? '#0071e3' : 'rgba(255,255,255,0.88)',
                    borderRadius: 999,
                    padding: person.is_hidden ? '4px 10px' : 5,
                    cursor: 'pointer',
                    color: person.is_hidden ? '#fff' : '#64748b',
                    fontSize: 11,
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  {person.is_hidden ? (
                    <>
                      <Eye size={13} />
                      恢复显示
                    </>
                  ) : (
                    <EyeOff size={14} />
                  )}
                </button>
              </div>

              <div className="album-body" onClick={(e) => e.stopPropagation()}>
                {isEditing ? (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      autoFocus
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      onKeyDown={async (e) => {
                        if (e.key === 'Enter' && nameInput.trim()) {
                          await onRenamePerson(person.id, nameInput.trim());
                          setEditingId(null);
                        }
                      }}
                      placeholder="输入姓名"
                      style={{
                        flex: 1,
                        height: 30,
                        borderRadius: 6,
                        border: '1px solid #cbd5e1',
                        padding: '0 8px',
                        fontSize: 13,
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ height: 30, padding: '0 8px' }}
                      onClick={async () => {
                        if (!nameInput.trim()) return;
                        await onRenamePerson(person.id, nameInput.trim());
                        setEditingId(null);
                      }}
                    >
                      <Check size={14} />
                    </button>
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <div
                      style={{ fontWeight: 700, fontSize: 14, cursor: 'pointer' }}
                      onClick={() => onSelectPerson(person.id)}
                    >
                      {person.name || person.display_label}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setNameInput(person.name || '');
                        setEditingId(person.id);
                      }}
                      title="重命名人物"
                      style={{
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                        color: '#64748b',
                      }}
                    >
                      <Edit3 size={14} />
                    </button>
                  </div>
                )}
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                  {person.asset_count} 张照片
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface PlacesViewProps {
  gpsTotal: number;
  onOpenAsset: (asset: AssetItem, neighbors: AssetItem[]) => void;
  places: PlaceStat[];
  countries?: CountryPlaceStat[];
  query?: string;
  onFilterByCity: (city: string) => void;
  onOpenRenameCity?: (city: string, count: number) => void;
}

function placeName(place: PlaceStat) {
  return place.filter_city || place.label;
}

function placeKey(place: PlaceStat) {
  return JSON.stringify([place.country ?? '', placeName(place)]);
}

export function PlacesView({
  gpsTotal, onOpenAsset, places, countries = [], query = '', onFilterByCity, onOpenRenameCity,
}: PlacesViewProps) {
  const [mapMode, setMapMode] = useState(true);
  const [focus, setFocus] = useState<{ country: string; cityKey?: string }>();
  const search = query.trim().toLowerCase();
  const visible = places.filter((place) =>
    [place.label, place.filter_city, place.province, place.country].filter(Boolean).join(' ').toLowerCase().includes(search));
  const selected = visible.find((place) => placeKey(place) === focus?.cityKey) ?? (search && visible.length === 1 ? visible[0] : undefined);
  const country = selected ? selected.country ?? '' : search ? '' : focus?.country ?? countries[0]?.label ?? '';
  const countryStats = countries.find((item) => item.label === country);
  const matchingPlaces = country && !search ? visible.filter((place) => place.country === country) : visible;
  const bounds = (selected ? [selected] : matchingPlaces).reduce<PlaceStat['bounds']>((current, place) => {
    if (!place.bounds) return current;
    if (!current) return place.bounds;
    return { west: Math.min(current.west, place.bounds.west), east: Math.max(current.east, place.bounds.east),
      south: Math.min(current.south, place.bounds.south), north: Math.max(current.north, place.bounds.north) };
  }, undefined);
  const selectedCity = selected ? placeName(selected) : '';
  const showWorld = !country && !selected && !search && focus?.country === '';
  const isUniqueCity = (label: string) => places.filter((place) => placeName(place) === label).length === 1;
  const selectCity = (place: PlaceStat) => setFocus({ country: place.country ?? '', cityKey: placeKey(place) });

  return (
    <section className="scroll-view places-view atlas-view" aria-label="地点足迹">
      <div className="atlas-heading">
        <div><h1>照片地图</h1><p>{gpsTotal.toLocaleString('zh-CN')} 张带位置的照片 · {places.length.toLocaleString('zh-CN')} 个地点</p></div>
        <div className="photos-segments" aria-label="地点视图">
          <button type="button" aria-pressed={mapMode} onClick={() => setMapMode(true)}>地图</button>
          <button type="button" aria-pressed={!mapMode} onClick={() => setMapMode(false)}>地点列表</button>
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="library-empty">
          <MapPin size={32} strokeWidth={1.4} />
          <h2>{search ? '没有匹配的地点' : '暂无带位置信息的照片'}</h2>
          {!search && <p>导入带 GPS 信息的原始照片后，拍摄地点会出现在地图上。</p>}
        </div>
      ) : mapMode ? (
        <div className="atlas-workspace">
          <PlacesMap key={JSON.stringify([country, selectedCity, search, showWorld])} city={selectedCity} country={country}
            search={search} bounds={selected ? selected.bounds : countryStats?.bounds ?? bounds} startAtWorld={showWorld}
            onWorld={() => setFocus({ country: '' })} onOpen={onOpenAsset} />
          <aside className="atlas-rail" aria-label="拍摄地点">
            <div className="atlas-rail-header">
              <h2>拍摄地点</h2><small>{matchingPlaces.length} 个</small>
            </div>
            {!search && countries.length > 0 && <label className="atlas-country-picker">
              <span>国家或地区</span>
              <select value={country} onChange={(event) => setFocus({ country: event.target.value })}>
                <option value="">世界地图</option>
                {countries.map((item) => <option key={item.label} value={item.label}>
                  {item.label} · {item.asset_count.toLocaleString('zh-CN')} 张
                </option>)}
              </select>
            </label>}
            <div className="atlas-rail-list">
              {selectedCity && !search && <button type="button" className="atlas-place-link" onClick={() => setFocus({ country })}>
                <span className="atlas-place-symbol"><ArrowLeft size={17} /></span>
                <span><b>{country || '所有地点'}</b><small>返回地图概览</small></span>
              </button>}
              {matchingPlaces.map((place) => (
                <button type="button" className="atlas-place-link" key={placeKey(place)} aria-pressed={Boolean(selected && placeKey(selected) === placeKey(place))}
                  onClick={() => selectCity(place)}>
                  {place.cover_asset_id ? <img src={buildThumbUrl(place.cover_asset_id)} alt="" loading="lazy" />
                    : <span className="atlas-place-symbol"><MapPin size={17} /></span>}
                  <span><b>{placeName(place)}</b>
                    <small>{place.asset_count.toLocaleString('zh-CN')} 张{place.province && place.province !== placeName(place) ? ' · ' + place.province : ''}</small></span>
                  <ChevronRight size={15} />
                </button>
              ))}
            </div>
            {selected && isUniqueCity(selectedCity) && <div className="atlas-rail-footer">
              <button type="button" className="btn" onClick={() => onFilterByCity(selectedCity)}>在图库查看</button>
              {onOpenRenameCity && <button type="button" className="btn" onClick={() => onOpenRenameCity(selectedCity, selected.asset_count)}>规则命名</button>}
            </div>}
          </aside>
        </div>
      ) : (
        <div className="atlas-place-gallery">
          {visible.map((place) => <article key={placeKey(place)}>
            <button type="button" className="atlas-location-card" onClick={() => { selectCity(place); setMapMode(true); }}>
              {place.cover_asset_id ? <img src={buildThumbUrl(place.cover_asset_id)} alt="" loading="lazy" />
                : <span className="atlas-place-symbol"><MapPin size={20} /></span>}
              <span><strong>{placeName(place)}</strong><small>{place.country && place.country + ' · '}{place.asset_count} 张</small></span>
            </button>
            <footer>
              {isUniqueCity(placeName(place)) && <button type="button" className="btn" onClick={() => onFilterByCity(placeName(place))}>在图库查看</button>}
              {onOpenRenameCity && isUniqueCity(placeName(place)) && <button type="button" className="btn" onClick={() => onOpenRenameCity(placeName(place), place.asset_count)}>规则命名</button>}
            </footer>
          </article>)}
        </div>
      )}
    </section>
  );
}
