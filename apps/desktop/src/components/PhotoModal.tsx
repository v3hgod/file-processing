import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FolderPlus, FolderSearch, Info, Lock, Plus, Tag, Unlock, Users, X } from 'lucide-react';
import { api, buildPreviewUrl, buildThumbUrl } from '../api/client';
import type { AlbumItem, AssetItem, PersonItem, TagDefinition, TaxonomyNode } from '../types/api';
import { PhotoPreview } from './PhotoPreview';
import { OfflineMap } from './OfflineMap';
import { findPhotoOrigin, type PhotoOrigin } from './quickLookMotion';

interface PhotoModalProps {
  asset: AssetItem | null;
  immersive?: boolean;
  entering?: boolean;
  launchOrigin?: PhotoOrigin;
  previous?: AssetItem;
  next?: AssetItem;
  neighbors?: AssetItem[];
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onNavigate?: (asset: AssetItem) => void;
  nodes: TaxonomyNode[];
  tagCatalog?: TagDefinition[];
  albums?: AlbumItem[];
  people?: PersonItem[];
  onClose: () => void;
  onAssignNode: (assetId: string, nodeId: string) => Promise<void>;
  onUpdatedAsset?: () => Promise<void>;
}

function flattenNodes(roots: TaxonomyNode[]): Array<{ id: string; label: string }> {
  const result: Array<{ id: string; label: string }> = [];
  function walk(node: TaxonomyNode, prefix: string) {
    const label = prefix ? `${prefix} / ${node.name}` : node.name;
    result.push({ id: node.id, label });
    for (const child of node.children) {
      walk(child, label);
    }
  }
  for (const r of roots) walk(r, '');
  return result;
}

export function PhotoModal({
  asset,
  immersive = false,
  entering = false,
  launchOrigin,
  previous,
  next,
  neighbors = [],
  inspectorOpen,
  onToggleInspector,
  onNavigate,
  nodes,
  tagCatalog = [],
  albums = [],
  people = [],
  onClose,
  onAssignNode,
  onUpdatedAsset,
}: PhotoModalProps) {
  const [tags, setTags] = useState<string[]>([]);
  const [tagSources, setTagSources] = useState<Record<string, string[]>>({});
  const [newTagInput, setNewTagInput] = useState('');
  const [selectedPresetTag, setSelectedPresetTag] = useState('');
  const [targetAlbumId, setTargetAlbumId] = useState('');
  const [targetPersonId, setTargetPersonId] = useState('');
  const [isLockedLocal, setIsLockedLocal] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [returnTo, setReturnTo] = useState<PhotoOrigin | null>();
  const dialog = useRef<HTMLDivElement>(null);
  const id = asset?.id;
  const closing = returnTo !== undefined;
  const close = useCallback(() => {
    if (!immersive || !id) {
      onClose();
    } else if (!closing) {
      setReturnTo(findPhotoOrigin(id) ?? null);
    }
  }, [immersive, id, closing, onClose]);
  useEffect(() => {
    if (immersive && id) dialog.current?.focus({ preventScroll: true });
  }, [immersive, id]);

  useEffect(() => {
    if (!asset) return;
    setIsLockedLocal(Boolean(asset.is_locked));
    setMsg(null);
    setTags(asset.tags ?? []);
    let current = true;
    void api.getAssetTags(asset.id).then((res) => {
      if (!current) return;
      const sources: Record<string, string[]> = Object.create(null);
      for (const tag of res.items) (sources[tag.tag_value] ??= []).push(tag.source);
      setTagSources(sources);
      setTags(Object.keys(sources));
    }).catch(() => { /* Use the tags included with the photo. */ });
    return () => { current = false; };
  }, [asset]);

  const previousUrl = previous && buildPreviewUrl(previous.id);
  const nextUrl = next && buildPreviewUrl(next.id);
  useEffect(() => {
    const images = [previousUrl, nextUrl].flatMap((url) => {
      if (!url) return [];
      const image = new Image();
      image.fetchPriority = 'low';
      image.src = url;
      return [image];
    });
    return () => images.forEach((image) => image.removeAttribute('src'));
  }, [previousUrl, nextUrl]);

  useEffect(() => {
    if (!asset || closing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (event.key === 'Tab' && immersive && dialog.current) {
        const items = dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), video[controls]');
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && (target === first || target === dialog.current) && last) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && target === last && first) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (target?.closest('input, textarea, select, video, [contenteditable]')) return;
      if (immersive && event.key === ' ' && !target?.closest('button, a, [role="button"]')) {
        event.preventDefault();
        if (!event.repeat) close();
        return;
      }
      if (window.getSelection()?.toString()) return;
      const neighbor = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : undefined;
      if (neighbor && onNavigate) {
        event.preventDefault();
        onNavigate(neighbor);
      } else if (immersive && event.key.toLowerCase() === 'i' && !event.repeat) {
        event.preventDefault();
        onToggleInspector();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [asset, previous, next, onNavigate, close, closing, immersive, onToggleInspector]);

  if (!asset) return null;
  const flatOptions = flattenNodes(nodes);
  const effectiveLocked = isLockedLocal || Boolean(asset.source_locked);

  const handleToggleLock = async () => {
    const next = !isLockedLocal;
    await api.toggleAssetLock(asset.id, next);
    setIsLockedLocal(next);
    setMsg(next ? '已锁定此照片（只新增不删减、不调整）：可继续追加标签，禁止删除标签/改类/重命名/清理。' : '已解锁此照片，恢复可编辑状态。');
    await onUpdatedAsset?.();
  };

  const handleAddTag = async (tagVal: string) => {
    const clean = tagVal.trim();
    if (!clean) return;
    const res = await api.batchUpdateAssetTags([asset.id], [clean], [], true);
    if (res.skipped_locked > 0 && res.updated_assets === 0) {
      setMsg('照片或所属图库处于锁定状态，追加标签未生效。');
      return;
    }
    setTags((prev) => Array.from(new Set([...prev, clean])));
    setNewTagInput('');
    setSelectedPresetTag('');
    await onUpdatedAsset?.();
  };

  const handleRemoveTag = async (tagVal: string) => {
    const res = await api.batchUpdateAssetTags([asset.id], [], [tagVal]);
    if (res.skipped_locked > 0) {
      setMsg('照片或所属图库处于锁定状态，请先解锁后再移除标签。');
      return;
    }
    setTags((prev) => prev.filter((t) => t !== tagVal));
    await onUpdatedAsset?.();
  };

  return (
    <div className={`modal-backdrop ${immersive ? 'quicklook-backdrop' : ''}`}
      data-entering={entering} data-closing={closing} onClick={close}>
      <div className={`modal-card ${immersive ? 'quicklook-card' : ''}`} ref={dialog}
        aria-label={asset.file_name} aria-modal="true" role="dialog" tabIndex={-1} inert={closing}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(event) => {
          if (immersive && event.target instanceof Element && event.target.closest('button')) event.preventDefault();
        }}>
        <PhotoPreview key={asset.id} asset={asset} interactive={immersive} hasFilmstrip={immersive && neighbors.length > 1}
          launchOrigin={immersive ? launchOrigin : undefined} returnTo={returnTo} onReturned={onClose}>
          {immersive && <div className="quicklook-header">
            <span title={asset.file_name}>{asset.file_name}</span>
            <button type="button" className="btn" aria-pressed={inspectorOpen} onClick={onToggleInspector}>
              <Info size={16} /> 信息
            </button>
            <button type="button" className="btn" aria-label="关闭照片预览" onClick={close}><X size={17} /></button>
          </div>}
          {onNavigate && (previous || next) && (
            <div className="modal-preview-navigation">
              <button type="button" className="btn" disabled={!previous} aria-label="上一张"
                onClick={() => previous && onNavigate(previous)}><ChevronLeft size={20} /></button>
              <button type="button" className="btn" disabled={!next} aria-label="下一张"
                onClick={() => next && onNavigate(next)}><ChevronRight size={20} /></button>
            </div>
          )}
          {immersive && onNavigate && neighbors.length > 1 && (
            <div className="photo-filmstrip" aria-label="附近照片">
              {neighbors.map((neighbor) => (
                <button type="button" key={neighbor.id} aria-current={neighbor.id === asset.id ? 'true' : undefined}
                  title={neighbor.file_name} onClick={() => neighbor.id !== asset.id && onNavigate(neighbor)}>
                  <img src={buildThumbUrl(neighbor.id)} alt={neighbor.file_name} />
                </button>
              ))}
            </div>
          )}
        </PhotoPreview>

        {(!immersive || inspectorOpen) && <div className="modal-meta">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 15, wordBreak: 'break-all', flex: 1 }}>{asset.file_name}</strong>
            <button
              type="button"
              className={`btn ${isLockedLocal ? 'btn-subtle-warm' : ''}`}
              style={{ height: 30, fontSize: 12, padding: '0 10px' }}
              onClick={() => void handleToggleLock()}
              title="锁定照片后，全库批量整理/重命名/重新识别/去重均不会影响该照片"
            >
              {isLockedLocal ? <Lock size={13} /> : <Unlock size={13} />}
              {isLockedLocal ? '已锁定照片' : '锁定保护'}
            </button>
            <button
              type="button"
              onClick={close}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer' }}
            >
              <X size={18} />
            </button>
          </div>

          {asset.source_locked && (
            <div style={{ fontSize: 11.5, color: '#b45309', background: '#fffbeb', padding: '6px 10px', borderRadius: 8 }}>
              🔒 所属图库源目录已锁定，全局批量更改将自动跳过此照片。
            </div>
          )}
          {msg && (
            <div style={{ fontSize: 11.5, color: '#0071e3', background: '#eef6ff', padding: '6px 10px', borderRadius: 8 }}>
              {msg}
            </div>
          )}

          <div style={{ fontSize: 12, color: '#475569', display: 'grid', gap: 6 }}>
            <div>
              <b>拍摄时间：</b>
              {asset.captured_at ? asset.captured_at.replace('T', ' ').slice(0, 19) : '未知'}
            </div>
            <div>
              <b>尺寸大小：</b>
              {asset.width && asset.height ? `${asset.width} × ${asset.height}` : '未知'} ·{' '}
              {(asset.file_size / 1024).toFixed(1)} KB
            </div>
            <div>
              <b>拍摄设备：</b>
              {asset.camera_model || '未记录相机型号'}
            </div>
            <div>
              <b>拍摄定位：</b>
              {asset.latitude !== null && asset.longitude !== null
                ? `${asset.city ? `${asset.city} · ` : ''}${asset.latitude}, ${asset.longitude}`
                : '无定位信息'}
            </div>
            {immersive && asset.latitude !== null && asset.longitude !== null && (
              <div className="inspector-map" aria-label="照片拍摄位置">
                <OfflineMap camera={{ longitude: asset.longitude, latitude: asset.latitude, zoom: 9 }}
                  size={{ width: 280, height: 126 }} point={[asset.longitude, asset.latitude]} />
              </div>
            )}
            <div>
              <b>当前路径：</b>
              <span style={{ wordBreak: 'break-all', color: '#64748b' }}>
                {asset.current_path}
              </span>
            </div>
            <div>
              <b>归类说明：</b>
              {asset.classification_reason || '暂未分类'}
            </div>
            {(asset.face_count ?? 0) > 0 && (
              <div>
                <b>检测到人脸：</b>
                {asset.face_count} 张
              </div>
            )}
            {asset.ocr_text && (
              <div>
                <b>图内文字识别：</b>
                <span style={{ color: '#475569', wordBreak: 'break-all' }}>
                  {asset.ocr_text}
                </span>
              </div>
            )}
          </div>

          {/* 照片标签化管理（包含未出现的标签库） */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
              padding: '10px 12px',
              borderRadius: 10,
              background: '#f5f5f7',
              border: '1px solid rgba(0,0,0,0.06)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: '#1d1d1f' }}>
              <Tag size={13} color="#0071e3" />
              <span>照片标签 ({tags.length})</span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {tags.length === 0 ? (
                <span style={{ fontSize: 11.5, color: '#86868b' }}>暂无标签，可在下方从体系选入或新建</span>
              ) : (
                tags.map((t) => (
                  <span
                    key={t}
                    title={tagSources[t]?.map((source) => source === 'vlm' ? '视觉模型' : source === 'manual' ? '手动' : source).join('、')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 11.5,
                      padding: '3px 9px',
                      borderRadius: 999,
                      background: '#fff',
                      border: '1px solid rgba(0,0,0,0.1)',
                      fontWeight: 600,
                    }}
                  >
                    {t}
                    {!effectiveLocked && (
                      <button
                        type="button"
                        onClick={() => void handleRemoveTag(t)}
                        style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, color: '#6e6e73' }}
                        title="移除此标签"
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {tagCatalog.length > 0 && (
                <select
                  value={selectedPresetTag}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedPresetTag(val);
                    if (val) void handleAddTag(val);
                  }}
                  style={{ height: 30, borderRadius: 8, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12, maxWidth: 165 }}
                >
                  <option value="">+ 从标签体系选取...</option>
                  {tagCatalog.map((td) => (
                    <option key={td.id} value={td.name}>
                      {td.emoji} {td.name} ({td.asset_count})
                    </option>
                  ))}
                </select>
              )}
              <input
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newTagInput.trim()) void handleAddTag(newTagInput);
                }}
                placeholder={effectiveLocked ? '仅可追加新标签...' : '输入自定义标签回车添加...'}
                style={{ flex: 1, minWidth: 120, height: 30, borderRadius: 8, border: '1px solid rgba(0,0,0,0.12)', padding: '0 8px', fontSize: 12 }}
              />
              <button
                type="button"
                className="btn"
                style={{ height: 30, padding: '0 8px', fontSize: 12 }}
                disabled={!newTagInput.trim()}
                onClick={() => void handleAddTag(newTagInput)}
              >
                <Plus size={13} />
                贴标签
              </button>
            </div>
            {effectiveLocked && (
              <div style={{ fontSize: 11, color: '#b45309' }}>
                🔒 已锁定：支持追加标签或加入图集，不可移除已有标签或修改分类
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ fontSize: 12, fontWeight: 600 }}>手动调整所属分类节点</label>
            <select
              disabled={effectiveLocked}
              value={asset.primary_node_id || ''}
              onChange={(e) => {
                if (e.target.value) {
                  void onAssignNode(asset.id, e.target.value).catch((err) => setMsg(String(err)));
                }
              }}
              style={{
                height: 36,
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                padding: '0 8px',
                fontSize: 13,
              }}
            >
              <option value="">-- 选择目标节点 --</option>
              {flatOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {(albums.length > 0 || people.length > 0) && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                padding: '10px 12px',
                borderRadius: 10,
                background: '#f5f5f7',
                border: '1px solid rgba(0,0,0,0.06)',
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 700, color: '#1d1d1f' }}>快速添加到人像 / 图集</span>
              {albums.length > 0 && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    value={targetAlbumId}
                    onChange={(e) => setTargetAlbumId(e.target.value)}
                    style={{ flex: 1, height: 30, borderRadius: 8, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12 }}
                  >
                    <option value="">选择目标图集...</option>
                    {albums.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.is_locked ? '🔒 ' : ''}{a.title} ({a.asset_count})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 30, padding: '0 9px', fontSize: 12 }}
                    disabled={!targetAlbumId}
                    onClick={async () => {
                      await api.addAssetsToAlbum(targetAlbumId, [asset.id]);
                      const albTitle = albums.find((a) => a.id === targetAlbumId)?.title || '图集';
                      setMsg(`已将此照片加入图集「${albTitle}」。`);
                      setTargetAlbumId('');
                      await onUpdatedAsset?.();
                    }}
                  >
                    <FolderPlus size={13} />
                    加入图集
                  </button>
                </div>
              )}
              {people.length > 0 && (
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    value={targetPersonId}
                    onChange={(e) => setTargetPersonId(e.target.value)}
                    style={{ flex: 1, height: 30, borderRadius: 8, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12 }}
                  >
                    <option value="">选择目标人物...</option>
                    {people.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name || p.display_label} ({p.asset_count})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 30, padding: '0 9px', fontSize: 12 }}
                    disabled={!targetPersonId}
                    onClick={async () => {
                      await api.moveAssetsToPerson([asset.id], targetPersonId);
                      const ppl = people.find((p) => p.id === targetPersonId);
                      setMsg(`已将此照片归入人像「${ppl?.name || ppl?.display_label || '人物'}」。`);
                      setTargetPersonId('');
                      await onUpdatedAsset?.();
                    }}
                  >
                    <Users size={13} />
                    归入人像
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            className="btn"
            onClick={() => {
              if (window.organizerBridge) {
                void window.organizerBridge.revealInExplorer(asset.current_path);
              }
            }}
          >
            <FolderSearch size={15} />
            在资源管理器中定位文件
          </button>
        </div>}
      </div>
    </div>
  );
}
