import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { api, buildThumbUrl } from '../api/client';
import type {
  DedupGroupsResponse,
  DedupSettings,
  DuplicateGroup,
  RecoverableAssetItem,
} from '../types/api';

interface DedupViewProps {
  refreshTrigger: number;
  onChanged: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function similarityLabel(group: DuplicateGroup): string {
  if (group.kind === 'exact_sha256') return '完全重复 · 文件内容一致';
  if (group.similarity_level === 'high_burst') return '高度连拍相似 · 画质优选推荐';
  return '画面相近 · 建议人工比对后决定';
}

export function DedupView({ refreshTrigger, onChanged }: DedupViewProps) {
  const [data, setData] = useState<DedupGroupsResponse | null>(null);
  const [settings, setSettings] = useState<DedupSettings>({
    auto_dedup_after_scan: false,
    auto_scope: 'exact_only',
    delete_mode: 'trash',
  });
  const [tab, setTab] = useState<'all' | 'exact' | 'similar' | 'recoverable'>('all');
  const [recoverable, setRecoverable] = useState<RecoverableAssetItem[]>([]);
  const [selectedRecoverIds, setSelectedRecoverIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [burstMessage, setBurstMessage] = useState('');
  const [confirmPermanent, setConfirmPermanent] = useState(false);
  const [keepOverrides, setKeepOverrides] = useState<Record<string, string>>({});
  const [resultBanner, setResultBanner] = useState<{
    deleted: number;
    reclaimed: number;
    mode: string;
    skipped: Array<{ id: string; reason: string }>;
    pendingSimilar?: number;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [groupsRes, settingsRes, recRes] = await Promise.all([
        api.getDedupGroups(6),
        api.getDedupSettings(),
        api.getRecoverableDedupAssets(),
      ]);
      setData(groupsRes);
      setSettings(settingsRes);
      setRecoverable(recRes.items);
      setSelectedRecoverIds([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTrigger]);

  const handleSaveSettings = async (patch: Partial<DedupSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    await api.saveDedupSettings(next);
  };

  const handleAutoClean = async () => {
    if (settings.delete_mode === 'permanent' && !confirmPermanent) {
      setConfirmPermanent(true);
      return;
    }
    setConfirmPermanent(false);
    setCleaning(true);
    try {
      const res = await api.autoCleanDedup({
        scope: settings.auto_scope,
        delete_mode: settings.delete_mode,
        max_hamming: 6,
      });
      setResultBanner({
        deleted: res.deleted_count,
        reclaimed: res.reclaimed_bytes,
        mode: res.delete_mode,
        skipped: res.skipped,
        pendingSimilar: res.pending_similar_count,
      });
      await loadData();
      await onChanged();
    } finally {
      setCleaning(false);
    }
  };

  const handleCleanSingleGroup = async (group: DuplicateGroup) => {
    const keepId = keepOverrides[group.group_id] || group.recommended_keep_id;
    const toDelete = group.items
      .filter((it) => it.id !== keepId)
      .map((it) => ({ asset_id: it.id, keep_id: keepId }));
    if (toDelete.length === 0) return;

    setCleaning(true);
    try {
      const res = await api.autoCleanDedup({
        scope: settings.auto_scope,
        delete_mode: 'trash',
        selected_deletes: toDelete,
        max_hamming: 6,
      });
      setResultBanner({
        deleted: res.deleted_count,
        reclaimed: res.reclaimed_bytes,
        mode: res.delete_mode,
        skipped: res.skipped,
      });
      await loadData();
      await onChanged();
    } finally {
      setCleaning(false);
    }
  };

  const saveBurst = async (group: DuplicateGroup, coverId: string) => {
    setCleaning(true);
    try {
      const result = await api.createBurstAlbum(group.group_id, group.items.map((item) => item.id), coverId);
      setBurstMessage(result.created ? '已在图集中创建连拍相册，保留每张原图。' : '这组连拍已在图集中。');
      await onChanged();
    } catch (error) {
      setBurstMessage(String(error));
    } finally {
      setCleaning(false);
    }
  };

  const exactGroups = data?.exact_groups ?? [];
  const similarGroups = data?.similar_groups ?? [];
  const shownGroups =
    tab === 'exact'
      ? exactGroups
      : tab === 'similar'
        ? similarGroups
        : [...exactGroups, ...similarGroups];

  return (
    <div className="scroll-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {burstMessage && <div role="status" className="scan-banner">{burstMessage}</div>}
      {/* 一键自动化去重控制面板 */}
      <section
        style={{
          background: '#fff',
          borderRadius: 14,
          border: '1px solid #e2e8f0',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          boxShadow: '0 1px 3px rgba(15,23,42,0.05)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>去重中心 · 一键自动化去重</h2>
              <span
                style={{
                  fontSize: 11.5,
                  padding: '2px 9px',
                  borderRadius: 999,
                  background: '#fff7ed',
                  color: '#c2410c',
                  fontWeight: 700,
                }}
              >
                4重防误删校验 · 至少保留1张主图
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 4 }}>
              当前检出完全重复 {data?.exact_count ?? 0} 组（可省{' '}
              {formatBytes(data?.exact_reclaimable_bytes ?? 0)}），连拍相似 {data?.similar_count ?? 0}{' '}
              组（可省 {formatBytes(data?.similar_reclaimable_bytes ?? 0)}）
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={() => void loadData()}
            >
              <RefreshCw size={14} />
              {loading ? '检测中...' : '重新检测'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={cleaning || (!data?.exact_count && !data?.similar_count)}
              onClick={() => void handleAutoClean()}
            >
              <Zap size={14} />
              {cleaning ? '正在去重...' : '⚡ 一键自动去重'}
            </button>
          </div>
        </div>

        {/* 策略与自动化配置栏 */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 16,
            paddingTop: 10,
            borderTop: '1px dashed #e2e8f0',
            fontSize: 12.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ color: '#475569', fontWeight: 600 }}>清理范围：</span>
            <select
              value={settings.auto_scope}
              onChange={(e) =>
                void handleSaveSettings({
                  auto_scope: e.target.value as DedupSettings['auto_scope'],
                })
              }
              style={{
                height: 32,
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                padding: '0 8px',
                fontSize: 12.5,
              }}
            >
              <option value="exact_only">仅清理完全重复照片（零风险推荐）</option>
              <option value="exact_and_high_burst">完全重复 + 高度连拍相似（自动择优保留最清晰）</option>
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ color: '#475569', fontWeight: 600 }}>清理方式：</span>
            <select
              value={settings.delete_mode}
              onChange={(e) => {
                setConfirmPermanent(false);
                void handleSaveSettings({
                  delete_mode: e.target.value as DedupSettings['delete_mode'],
                });
              }}
              style={{
                height: 32,
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                padding: '0 8px',
                fontSize: 12.5,
              }}
            >
              <option value="trash">移至系统回收站（推荐，误删可恢复）</option>
              <option value="permanent">永久删除副本（立即腾出磁盘空间）</option>
            </select>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={settings.auto_dedup_after_scan}
              onChange={(e) =>
                void handleSaveSettings({ auto_dedup_after_scan: e.target.checked })
              }
            />
            <span>扫描完成后自动执行完全重复清理</span>
          </label>
        </div>

        {/* 永久删除二次确认条 */}
        {confirmPermanent && (
          <div
            style={{
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: 10,
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 12.5,
              color: '#991b1b',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={16} />
              <span>
                当前选择了「永久删除」，副本将不经过回收站直接删除。每组至少保留 1 张最佳主图并自动迁移图集归属。确认继续吗？
              </span>
            </div>
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <button type="button" className="btn" onClick={() => setConfirmPermanent(false)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleAutoClean()}
              >
                确认永久清理
              </button>
            </div>
          </div>
        )}

        {/* 执行结果反馈条 */}
        {resultBanner && (
          <div
            style={{
              background: '#ecfdf5',
              border: '1px solid #a7f3d0',
              borderRadius: 10,
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              fontSize: 12.5,
              color: '#065f46',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <CheckCircle2 size={16} />
              <strong>
                已安全清理 {resultBanner.deleted} 张重复副本，释放 {formatBytes(resultBanner.reclaimed)}
                （{resultBanner.mode === 'permanent' ? '已永久删除' : '已移至系统回收站'}）
              </strong>
              {resultBanner.pendingSimilar ? (
                <span>
                  · 另有 {resultBanner.pendingSimilar} 组相似连拍保留在下方供人工比对
                </span>
              ) : null}
              {resultBanner.skipped.length > 0 && (
                <span style={{ color: '#b45309' }}>
                  · 安全校验已跳过 {resultBanner.skipped.length} 项磁盘变动文件
                </span>
              )}
            </div>
            <button
              type="button"
              className="btn"
              style={{ height: 28, fontSize: 11.5 }}
              onClick={() => setResultBanner(null)}
            >
              关闭提示
            </button>
          </div>
        )}
      </section>

      {/* 分组过滤标签 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div className="triage-tabs">
          <button
            type="button"
            className={`triage-tab ${tab === 'all' ? 'active' : ''}`}
            onClick={() => setTab('all')}
          >
            全部重复组 ({exactGroups.length + similarGroups.length})
          </button>
          <button
            type="button"
            className={`triage-tab ${tab === 'exact' ? 'active' : ''}`}
            onClick={() => setTab('exact')}
          >
            完全重复 ({exactGroups.length})
          </button>
          <button
            type="button"
            className={`triage-tab ${tab === 'similar' ? 'active' : ''}`}
            onClick={() => setTab('similar')}
          >
            连拍相似 ({similarGroups.length})
          </button>
          <button
            type="button"
            className={`triage-tab ${tab === 'recoverable' ? 'active' : ''}`}
            onClick={() => setTab('recoverable')}
            title="查看误标记为待清理重复/杂图/忽略的照片，支持一键恢复为正常照片"
          >
            待恢复 / 已忽略 ({recoverable.length})
          </button>
        </div>

        <div style={{ fontSize: 12, color: '#64748b', display: 'flex', alignItems: 'center', gap: 6 }}>
          <ShieldCheck size={14} color="#059669" />
          <span>删除前实时核验磁盘大小与内容指纹，已进回收站可在 Windows 回收站还原后重新扫描</span>
        </div>
      </div>

      {/* 误标恢复 / 重复组对比列表 */}
      {tab === 'recoverable' ? (
        recoverable.length === 0 ? (
          <div className="empty-state" style={{ background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0' }}>
            <CheckCircle2 size={32} color="#10b981" />
            <div style={{ fontWeight: 700, fontSize: 15, color: '#1d1d1f' }}>
              暂无已忽略或待清理照片
            </div>
            <div style={{ fontSize: 12.5, color: '#6e6e73', maxWidth: 480, lineHeight: 1.6 }}>
              所有图库照片目前均处于「正常」状态；若你先前已通过「移至系统回收站」清理过文件，可前往 Windows 桌面「回收站」右键点击「还原」，随后回软件点击顶部「扫描」即可恢复。
            </div>
          </div>
        ) : (
          <div
            style={{
              background: '#fff',
              borderRadius: 14,
              border: '1px solid rgba(0,0,0,0.08)',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ fontSize: 13, color: '#1d1d1f' }}>
                <strong>共 {recoverable.length} 张非正常状态照片</strong>（含审核台标为待清理重复、杂图预审、已忽略）
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setSelectedRecoverIds(
                      selectedRecoverIds.length === recoverable.length ? [] : recoverable.map((r) => r.id),
                    )
                  }
                >
                  {selectedRecoverIds.length === recoverable.length ? '取消全选' : '全选本页'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={async () => {
                    const ids = selectedRecoverIds.length > 0 ? selectedRecoverIds : recoverable.map((r) => r.id);
                    await api.triageAssets(ids, 'normal');
                    await Promise.all([loadData(), onChanged()]);
                  }}
                >
                  <RotateCcw size={14} />
                  {selectedRecoverIds.length > 0
                    ? `恢复所选 (${selectedRecoverIds.length}) 为正常`
                    : '全部恢复为正常照片'}
                </button>
              </div>
            </div>

            <div className="photo-grid">
              {recoverable.map((item) => {
                const checked = selectedRecoverIds.includes(item.id);
                return (
                  <div
                    key={item.id}
                    onClick={() =>
                      setSelectedRecoverIds((prev) =>
                        prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id],
                      )
                    }
                    style={{
                      borderRadius: 12,
                      border: checked ? '2px solid #0071e3' : '1px solid rgba(0,0,0,0.1)',
                      background: checked ? '#eef6ff' : '#fff',
                      overflow: 'hidden',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ position: 'relative', height: 140, background: '#f2f2f7' }}>
                      <img
                        src={buildThumbUrl(item.id)}
                        alt={item.file_name}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                      <span
                        style={{
                          position: 'absolute',
                          top: 8,
                          left: 8,
                          fontSize: 10.5,
                          fontWeight: 700,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: 'rgba(29,29,31,0.78)',
                          color: '#fff',
                        }}
                      >
                        {item.triage_status === 'junk_confirmed'
                          ? '待清理确认'
                          : item.triage_status === 'ignored'
                            ? '已忽略'
                            : '杂图预审'}
                      </span>
                    </div>
                    <div style={{ padding: '8px 10px', fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.file_name}
                      </div>
                      <button
                        type="button"
                        className="btn"
                        style={{ height: 28, fontSize: 11.5, justifyContent: 'center' }}
                        onClick={async (e) => {
                          e.stopPropagation();
                          await api.triageAssets([item.id], 'normal');
                          await Promise.all([loadData(), onChanged()]);
                        }}
                      >
                        <RotateCcw size={12} />
                        恢复为正常
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )
      ) : shownGroups.length === 0 ? (
        <div className="empty-state" style={{ background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0' }}>
          <Sparkles size={32} color="#10b981" />
          <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>
            当前没有待清理的重复或相似照片
          </div>
          <div style={{ fontSize: 12.5, color: '#64748b' }}>
            所有已扫描照片均已保持唯一状态。若刚刚导入了新文件夹，可点击右上角「重新检测」。
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {shownGroups.map((group) => {
            const keepId = keepOverrides[group.group_id] || group.recommended_keep_id;
            const isExact = group.kind === 'exact_sha256';
            return (
              <div
                key={group.group_id}
                style={{
                  background: '#fff',
                  borderRadius: 14,
                  border: '1px solid #e2e8f0',
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 700,
                        padding: '3px 9px',
                        borderRadius: 999,
                        background: isExact ? '#fef2f2' : '#fffbeb',
                        color: isExact ? '#b91c1c' : '#b45309',
                      }}
                    >
                      {similarityLabel(group)}
                    </span>
                    <span style={{ fontSize: 12.5, color: '#475569' }}>
                      共 {group.count} 张 · 清理其余副本可腾出{' '}
                      <strong>{formatBytes(group.reclaimable_bytes)}</strong>
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {group.similarity_level === 'high_burst' && (
                      <button type="button" className="btn" disabled={cleaning}
                        title="将整组添加到图集，以选中的照片作为封面"
                        onClick={() => void saveBurst(group, keepId)}>
                        合为连拍图集
                      </button>
                    )}
                    {group.items.some((i) => i.triage_status !== 'normal') && (
                      <button
                        type="button"
                        className="btn"
                        disabled={cleaning}
                        onClick={async () => {
                          await api.triageAssets(
                            group.items.map((i) => i.id),
                            'normal',
                          );
                          await Promise.all([loadData(), onChanged()]);
                        }}
                      >
                        <RotateCcw size={14} />
                        全部恢复为正常
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn"
                      disabled={cleaning}
                      onClick={async () => {
                        await api.triageAssets(
                          group.items.map((i) => i.id),
                          'ignored',
                        );
                        await Promise.all([loadData(), onChanged()]);
                      }}
                      title="本组都是不同好照片，跳过不再提示去重（可在「待恢复/已忽略」中随时撤销）"
                    >
                      全部保留（跳过此组）
                    </button>
                    <button
                      type="button"
                      className="btn btn-amber"
                      disabled={cleaning}
                      onClick={() => void handleCleanSingleGroup(group)}
                    >
                      <Trash2 size={14} />
                      移至回收站 · {group.items.length - 1} 张副本
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
                    gap: 12,
                  }}
                >
                  {group.items.map((item) => {
                    const isKeep = item.id === keepId;
                    return (
                      <div
                        key={item.id}
                        onClick={() =>
                          setKeepOverrides((prev) => ({
                            ...prev,
                            [group.group_id]: item.id,
                          }))
                        }
                        style={{
                          borderRadius: 11,
                          border: isKeep ? '2px solid #16a34a' : '1px solid #cbd5e1',
                          background: isKeep ? '#f0fdf4' : '#f8fafc',
                          overflow: 'hidden',
                          cursor: 'pointer',
                          position: 'relative',
                        }}
                      >
                        <div style={{ position: 'relative', height: 145, background: '#e2e8f0' }}>
                          <img
                            src={buildThumbUrl(item.id)}
                            alt={item.file_name}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                          <span
                            style={{
                              position: 'absolute',
                              top: 8,
                              left: 8,
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: 999,
                              background: isKeep ? '#16a34a' : 'rgba(15,23,42,0.72)',
                              color: '#fff',
                            }}
                          >
                            {isKeep ? '保留主图' : '待清理副本'}
                          </span>
                        </div>

                        <div style={{ padding: '9px 10px', fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div
                            style={{
                              fontWeight: 700,
                              color: '#0f172a',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={item.file_name}
                          >
                            {item.file_name}
                          </div>
                          <div style={{ color: '#475569' }}>
                            {item.width && item.height ? `${item.width}×${item.height}` : '尺寸未知'} ·{' '}
                            {formatBytes(item.file_size)}
                            {item.blur_score != null ? ` · 清晰度 ${Math.round(item.blur_score)}` : ''}
                          </div>
                          <div
                            style={{
                              color: '#94a3b8',
                              fontSize: 10.5,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={item.current_path}
                          >
                            {item.current_path}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
