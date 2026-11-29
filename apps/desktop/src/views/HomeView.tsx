import { useState } from 'react';
import {
  Check,
  Copy,
  FolderPlus,
  Heart,
  Image as ImageIcon,
  Layers,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Tag,
  Trash2,
  Zap,
} from 'lucide-react';
import authorAvatar from '../assets/author-avatar.png';
import { buildThumbUrl } from '../api/client';
import { AUTHOR_WECHAT_ID, AUTHOR_WECHAT_NICKNAME } from '../components/DonateModal';
import type { ActiveView, AiStatus, ScanStatus, SystemOverview, UpdateCheckResult } from '../types/api';

interface HomeViewProps {
  overview: SystemOverview | null;
  scanStatus: ScanStatus | null;
  aiStatus: AiStatus | null;
  appVersion: string;
  updateResult: UpdateCheckResult | null;
  onAddFolders: () => Promise<void>;
  onScanAndAnalyze: () => Promise<void>;
  onOpenRename: () => void;
  onJumpView: (view: ActiveView) => void;
  onOpenDonate: () => void;
  onOpenUpdateModal: () => void;
  onRollbackBatch: (batchId: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatModeLabel(mode: string): string {
  if (mode === 'move') return '移动整理';
  if (mode === 'copy') return '安全复制';
  if (mode === 'rename') return '批量重命名';
  if (mode === 'dedup') return '去重清理';
  return mode;
}

function formatStatusBadge(status: string): { label: string; bg: string; color: string } {
  if (status === 'completed') return { label: '已完成', bg: '#dcfce7', color: '#15803d' };
  if (status === 'rolled_back') return { label: '已撤销', bg: '#f1f5f9', color: '#475569' };
  if (status === 'partial_failed') return { label: '部分成功', bg: '#fef3c7', color: '#b45309' };
  return { label: '执行中', bg: '#dbeafe', color: '#1d4ed8' };
}

export function HomeView({
  overview,
  scanStatus,
  aiStatus,
  appVersion,
  updateResult,
  onAddFolders,
  onScanAndAnalyze,
  onOpenRename,
  onJumpView,
  onOpenDonate,
  onOpenUpdateModal,
  onRollbackBatch,
}: HomeViewProps) {
  const [copiedWx, setCopiedWx] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  const isBusy = Boolean(scanStatus?.is_scanning || aiStatus?.progress?.is_running);
  const categorizedPct = overview?.categorized_pct ?? 0;

  const handleCopyWechat = async () => {
    try {
      await navigator.clipboard.writeText(AUTHOR_WECHAT_ID);
      setCopiedWx(true);
      setTimeout(() => setCopiedWx(false), 2400);
    } catch {
      onOpenDonate();
    }
  };

  return (
    <div className="home-scroll">
      {/* 顶部 Hero 主看板 */}
      <section className="home-hero">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="home-hero-badge">
            <Sparkles size={13} />
            <span>
              文件处理 v{appVersion} · 纯中文界面 · 离线本地处理保护隐私
            </span>
          </div>
          <h1 style={{ margin: 0, fontSize: 23, fontWeight: 800, letterSpacing: 0.2 }}>
            智能梳理你的每一张照片与文件夹
          </h1>
          <p style={{ margin: '8px 0 0', fontSize: 13, opacity: 0.92, lineHeight: 1.55 }}>
            自动识别人像、旅行地点、风景与证件截图；支持彩色脑图拖拽分类、一键按规则重命名、自动检测清理重复照片，所有整理操作均可随时一键撤销。
          </p>

          <div className="home-hero-actions">
            <button type="button" className="hero-btn white" onClick={() => void onAddFolders()}>
              <FolderPlus size={15} />
              添加本地文件夹
            </button>
            <button
              type="button"
              className="hero-btn glass"
              disabled={isBusy}
              onClick={() => void onScanAndAnalyze()}
            >
              <Zap size={15} />
              {scanStatus?.is_scanning
                ? `正在扫描 (${scanStatus.processed}/${scanStatus.discovered})...`
                : aiStatus?.progress?.is_running
                  ? `智能识别中 (${aiStatus.progress.processed}/${aiStatus.progress.total})...`
                  : '一键扫描并智能归类'}
            </button>
            <button type="button" className="hero-btn glass" onClick={onOpenRename}>
              <Tag size={15} />
              一键按规则重命名
            </button>
            <button type="button" className="hero-btn glass" onClick={() => onJumpView('dedup')}>
              <Trash2 size={15} />
              一键自动去重
            </button>
          </div>
        </div>

        <div className="hero-progress-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span style={{ fontSize: 12.5, opacity: 0.9 }}>资料库归类完成度</span>
            <strong style={{ fontSize: 22 }}>{categorizedPct}%</strong>
          </div>
          <div
            style={{
              marginTop: 8,
              height: 7,
              borderRadius: 999,
              background: 'rgba(255,255,255,0.22)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${Math.min(100, Math.max(0, categorizedPct))}%`,
                height: '100%',
                borderRadius: 999,
                background: '#fff',
                transition: 'width 0.35s ease',
              }}
            />
          </div>
          <div style={{ marginTop: 10, fontSize: 11.5, opacity: 0.9, lineHeight: 1.5 }}>
            <div>
              已添加 {overview?.sources_count ?? 0} 个文件夹（{overview?.watching_count ?? 0} 个实时守护中）
            </div>
            <div>
              待处理疑似废片 {overview?.junk_suspected_count ?? 0} 张 · 待审提案{' '}
              {overview?.pending_proposals_count ?? 0} 项
            </div>
          </div>
        </div>
      </section>

      {/* 四个核心指标卡片 */}
      <section className="kpi-grid">
        <div className="kpi-card" onClick={() => onJumpView('timeline')}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: '#64748b', fontSize: 12 }}>
            <span>已纳管照片总数</span>
            <ImageIcon size={16} color="#2563eb" />
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0f172a', margin: '6px 0 4px' }}>
            {overview?.total_photos ?? 0} <span style={{ fontSize: 13, fontWeight: 600 }}>张</span>
          </div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>
            本周新增 +{overview?.weekly_new ?? 0} · {overview?.people_count ?? 0} 位人物 ·{' '}
            {overview?.cities_count ?? 0} 个城市
          </div>
        </div>

        <div className="kpi-card" onClick={() => onJumpView('mindmap')}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: '#64748b', fontSize: 12 }}>
            <span>分类脑图与目录</span>
            <Layers size={16} color="#059669" />
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0f172a', margin: '6px 0 4px' }}>
            {overview?.categories_count ?? 0} 大类{' '}
            <span style={{ fontSize: 14, fontWeight: 600, color: '#475569' }}>
              / {overview?.subcategories_count ?? 0} 子类
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: '#047857' }}>
            点击进入彩色脑图，支持增删改分类与批量重命名
          </div>
        </div>

        <div className="kpi-card" onClick={() => onJumpView('dedup')}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: '#64748b', fontSize: 12 }}>
            <span>待清理重复照片</span>
            <Trash2 size={16} color="#ea580c" />
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#ea580c', margin: '6px 0 4px' }}>
            {overview?.dedup_groups_count ?? 0} <span style={{ fontSize: 13, fontWeight: 600 }}>组</span>
          </div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>
            完全重复 {overview?.dedup_exact_count ?? 0} 组 · 可腾出空间{' '}
            {formatBytes(overview?.dedup_reclaimable_bytes ?? 0)}
          </div>
        </div>

        <div className="kpi-card" onClick={() => onJumpView('organize')}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: '#64748b', fontSize: 12 }}>
            <span>智能整理方案</span>
            <Sparkles size={16} color="#7c3aed" />
          </div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0f172a', margin: '6px 0 4px' }}>
            {overview?.pending_proposals_count ?? 0}{' '}
            <span style={{ fontSize: 13, fontWeight: 600 }}>条待确认</span>
          </div>
          <div style={{ fontSize: 11.5, color: '#64748b' }}>
            预览目标路径与文件名后再移动或复制，全程可回退
          </div>
        </div>
      </section>

      {/* 中部左右分栏：最近操作历史 & 最近事件图集 */}
      <section className="home-mid-split">
        <div className="home-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 14.5 }}>最近整理与重命名记录</strong>
            <button
              type="button"
              className="btn"
              style={{ height: 28, fontSize: 11.5 }}
              onClick={() => onJumpView('organize')}
            >
              全部历史
            </button>
          </div>

          {!overview?.recent_batches || overview.recent_batches.length === 0 ? (
            <div style={{ padding: '26px 12px', textAlign: 'center', color: '#94a3b8', fontSize: 12.5 }}>
              暂无整理执行记录。每一次文件移动、复制与批量重命名都会生成安全批次，支持随时一键还原。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {overview.recent_batches.slice(0, 5).map((b) => {
                const badge = formatStatusBadge(b.status);
                const canRollback = b.status === 'completed' && b.mode !== 'dedup';
                return (
                  <div
                    key={b.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '9px 11px',
                      borderRadius: 10,
                      border: '1px solid #e2e8f0',
                      background: '#f8fafc',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 12.5 }}>{formatModeLabel(b.mode)}</strong>
                        <span
                          style={{
                            fontSize: 11,
                            padding: '1px 7px',
                            borderRadius: 999,
                            background: badge.bg,
                            color: badge.color,
                            fontWeight: 600,
                          }}
                        >
                          {badge.label}
                        </span>
                        <span style={{ fontSize: 11.5, color: '#64748b' }}>
                          成功 {b.success_count} 项
                          {b.failed_count > 0 ? ` · 失败 ${b.failed_count} 项` : ''}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: '#94a3b8',
                          marginTop: 2,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {b.created_at.slice(0, 16).replace('T', ' ')} · {b.target_root || '原目录'}
                      </div>
                    </div>

                    {canRollback && (
                      <button
                        type="button"
                        className="btn"
                        style={{ height: 28, fontSize: 11.5, padding: '0 9px' }}
                        disabled={rollingBackId === b.id}
                        onClick={async () => {
                          setRollingBackId(b.id);
                          try {
                            await onRollbackBatch(b.id);
                          } finally {
                            setRollingBackId(null);
                          }
                        }}
                      >
                        <RotateCcw size={12} />
                        {rollingBackId === b.id ? '撤销中...' : '一键撤销'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="home-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 14.5 }}>最近精选图集</strong>
            <button
              type="button"
              className="btn"
              style={{ height: 28, fontSize: 11.5 }}
              onClick={() => onJumpView('albums')}
            >
              管理全部图集
            </button>
          </div>

          {!overview?.recent_albums || overview.recent_albums.length === 0 ? (
            <div style={{ padding: '26px 12px', textAlign: 'center', color: '#94a3b8', fontSize: 12.5 }}>
              扫描照片并运行智能识别后，系统将自动按时间与地点聚合成图文并茂的事件图集。
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
              {overview.recent_albums.slice(0, 4).map((album) => (
                <div
                  key={album.id}
                  onClick={() => onJumpView('albums')}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: 8,
                    borderRadius: 10,
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                    cursor: 'pointer',
                  }}
                >
                  {album.cover_asset_id ? (
                    <img
                      src={buildThumbUrl(album.cover_asset_id)}
                      alt={album.title}
                      style={{
                        width: 54,
                        height: 54,
                        borderRadius: 8,
                        objectFit: 'cover',
                        flexShrink: 0,
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 54,
                        height: 54,
                        borderRadius: 8,
                        background: '#e2e8f0',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#64748b',
                        flexShrink: 0,
                      }}
                    >
                      <ImageIcon size={20} />
                    </div>
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: '#0f172a',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {album.title}
                    </div>
                    <div style={{ fontSize: 11, color: '#64748b', marginTop: 3 }}>
                      {album.asset_count} 张照片
                      {album.location_summary ? ` · ${album.location_summary}` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 底部作者赞赏栏与多端口检查更新栏 */}
      <section className="home-bottom-strip">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <img
            src={authorAvatar}
            alt={AUTHOR_WECHAT_NICKNAME}
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              objectFit: 'cover',
              border: '1.5px solid #fdba74',
            }}
          />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700, color: '#0f172a' }}>
              <span>作者：{AUTHOR_WECHAT_NICKNAME}</span>
              <span
                style={{
                  fontSize: 11,
                  padding: '1px 8px',
                  borderRadius: 999,
                  background: '#fff7ed',
                  color: '#c2410c',
                  border: '1px solid #fed7aa',
                }}
              >
                微信 {AUTHOR_WECHAT_ID}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>
              本工具免费本地使用，如对你整理照片文件有帮助，欢迎自愿微信打赏支持作者持续维护。
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="btn" style={{ height: 32 }} onClick={() => void handleCopyWechat()}>
              {copiedWx ? <Check size={14} color="#16a34a" /> : <Copy size={14} />}
              {copiedWx ? '已复制微信号' : '复制微信号'}
            </button>
            <button type="button" className="btn btn-amber" style={{ height: 32 }} onClick={onOpenDonate}>
              <Heart size={14} fill="#ea580c" color="#ea580c" />
              扫码打赏作者
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span
            className={`ver-pill ${updateResult?.has_newer_version ? 'has-update' : ''}`}
            onClick={onOpenUpdateModal}
          >
            {updateResult?.has_newer_version
              ? `发现新版本 v${updateResult.latest_version}`
              : `当前已安装 v${appVersion}`}
          </span>
          <button type="button" className="btn" style={{ height: 32 }} onClick={onOpenUpdateModal}>
            <RefreshCw size={14} />
            多端口检查更新
          </button>
        </div>
      </section>
    </div>
  );
}
