import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  FolderPlus,
  Heart,
  History,
  Image as ImageIcon,
  Images,
  Layers,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Wand2,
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
  onOpenQuickOrganize: () => void;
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

function formatStatusBadge(status: string): { label: string; bg: string; color: string; dot: string } {
  if (status === 'completed') {
    return { label: '已完成', bg: '#ecfdf5', color: '#006645', dot: '#10b981' };
  }
  if (status === 'rolled_back') {
    return { label: '已撤销', bg: '#f1f5f9', color: '#475569', dot: '#94a3b8' };
  }
  if (status === 'partial_failed') {
    return { label: '部分成功', bg: '#fffbeb', color: '#b45309', dot: '#f59e0b' };
  }
  return { label: '执行中', bg: '#eef4ff', color: '#0050cb', dot: '#0066ff' };
}

export function HomeView({
  overview,
  scanStatus,
  aiStatus,
  appVersion,
  updateResult,
  onAddFolders,
  onScanAndAnalyze,
  onOpenQuickOrganize,
  onOpenRename,
  onJumpView,
  onOpenDonate,
  onOpenUpdateModal,
  onRollbackBatch,
}: HomeViewProps) {
  const [copiedWx, setCopiedWx] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [batchFilter, setBatchFilter] = useState<'all' | 'organize' | 'rename' | 'dedup'>('all');

  const isBusy = Boolean(scanStatus?.is_scanning || aiStatus?.progress?.is_running);
  const categorizedPct = Math.min(100, Math.max(0, overview?.categorized_pct ?? 0));
  const ringRadius = 36;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - categorizedPct / 100);

  const recentBatches = overview?.recent_batches ?? [];
  const filteredBatches = useMemo(() => {
    if (batchFilter === 'rename') return recentBatches.filter((b) => b.mode === 'rename');
    if (batchFilter === 'dedup') return recentBatches.filter((b) => b.mode === 'dedup');
    if (batchFilter === 'organize') return recentBatches.filter((b) => b.mode === 'move' || b.mode === 'copy');
    return recentBatches;
  }, [recentBatches, batchFilter]);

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
      {/* Stitch Studio Atmospheric Hero Banner */}
      <section className="home-hero">
        <div style={{ minWidth: 0 }}>
          <div className="home-hero-badge">
            <ShieldCheck size={13} />
            <span>
              本地资料库
            </span>
          </div>
          <h1 className="home-hero-title">资料库概览</h1>
          <p className="home-hero-desc">
            {overview ? `已收录 ${overview.total_photos.toLocaleString('zh-CN')} 张照片，来自 ${overview.sources_count} 个目录。` : '正在读取资料库…'}
          </p>

          <div className="home-hero-actions">
            <button type="button" className="hero-btn white" onClick={() => void onAddFolders()}>
              <FolderPlus size={15} color="#0066ff" />
              添加本地文件夹
            </button>
            <button type="button" className="hero-btn glass" onClick={onOpenQuickOrganize}>
              <Wand2 size={15} />
              一键整理文件夹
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
              按规则重命名
            </button>
            <button type="button" className="hero-btn glass" onClick={() => onJumpView('dedup')}>
              <Trash2 size={15} />
              自动去重
            </button>
          </div>
        </div>

        {/* Glassmorphic Health & Progress Card with SVG Ring */}
        <div className="hero-progress-box">
          <div className="hero-progress-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13.5, fontWeight: 700, color: '#ffffff' }}>
              <CheckCircle2 size={16} color="#6ee7b7" />
              <span>资料库归类完成度</span>
            </div>
            <span className="hero-progress-tag">本地隐私守护</span>
          </div>

          <div className="hero-progress-body">
            <div className="hero-ring-wrap">
              <svg width="86" height="86" viewBox="0 0 88 88" style={{ transform: 'rotate(-90deg)' }}>
                <circle
                  cx="44"
                  cy="44"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.16)"
                  strokeWidth="7.5"
                />
                <circle
                  cx="44"
                  cy="44"
                  r={ringRadius}
                  fill="none"
                  stroke="#4edea3"
                  strokeWidth="7.5"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  style={{ transition: 'stroke-dashoffset 0.4s ease' }}
                />
              </svg>
              <div className="hero-ring-center">
                <span className="hero-ring-val">{categorizedPct}%</span>
                <span className="hero-ring-lbl">归类度</span>
              </div>
            </div>

            <div className="hero-metric-list">
              <div className="hero-metric-row">
                <span style={{ color: 'rgba(226, 232, 240, 0.72)' }}>本地目录</span>
                <strong className="tabular-nums" style={{ color: '#ffffff' }}>
                  {overview?.sources_count ?? 0} 个 ({overview?.watching_count ?? 0} 守护中)
                </strong>
              </div>
              <div className="hero-metric-row">
                <span style={{ color: 'rgba(226, 232, 240, 0.72)' }}>疑似杂图</span>
                <strong className="tabular-nums" style={{ color: '#fcd34d' }}>
                  {overview?.junk_suspected_count ?? 0} 张
                </strong>
              </div>
              <div className="hero-metric-row">
                <span style={{ color: 'rgba(226, 232, 240, 0.72)' }}>待审提案</span>
                <strong className="tabular-nums" style={{ color: '#6ee7b7' }}>
                  {overview?.pending_proposals_count ?? 0} 项
                </strong>
              </div>
            </div>
          </div>

          <div className="hero-progress-foot">
            <span>全量索引与缩略图均存于本机</span>
            <button type="button" className="hero-foot-link" onClick={() => onJumpView('organize')}>
              <span>前往审核台</span>
              <ArrowRight size={13} />
            </button>
          </div>
        </div>
      </section>

      {/* 4-Column Stitch KPI Stat Cards */}
      <section className="kpi-grid">
        <button type="button" className="kpi-card" onClick={() => onJumpView('library')}>
          <div className="kpi-card-head">
            <span>已纳管照片总数</span>
            <span className="kpi-icon-badge" style={{ background: '#eef4ff', color: '#0066ff' }}>
              <ImageIcon size={16} />
            </span>
          </div>
          <div className="kpi-value">
            {overview?.total_photos ?? 0}
            <span className="kpi-unit">张</span>
          </div>
          <div className="kpi-foot">
            <span>
              本周新增 +{overview?.weekly_new ?? 0} · {overview?.people_count ?? 0} 位人物
            </span>
            <span className="tabular-nums">{overview?.cities_count ?? 0} 城</span>
          </div>
        </button>

        <button type="button" className="kpi-card" onClick={() => onJumpView('mindmap')}>
          <div className="kpi-card-head">
            <span>分类脑图与目录</span>
            <span className="kpi-icon-badge" style={{ background: '#ecfdf5', color: '#059669' }}>
              <Layers size={16} />
            </span>
          </div>
          <div className="kpi-value">
            {overview?.categories_count ?? 0}
            <span className="kpi-unit">大类 / {overview?.subcategories_count ?? 0} 子类</span>
          </div>
          <div className="kpi-foot" style={{ color: '#047857' }}>
            <span>进入彩色脑图 · 支持拖拽与批量改名</span>
          </div>
        </button>

        <button type="button" className="kpi-card" onClick={() => onJumpView('dedup')}>
          <div className="kpi-card-head">
            <span>待清理重复照片</span>
            <span className="kpi-icon-badge" style={{ background: '#fff7ed', color: '#ea580c' }}>
              <Trash2 size={16} />
            </span>
          </div>
          <div className="kpi-value" style={{ color: '#ea580c' }}>
            {overview?.dedup_groups_count ?? 0}
            <span className="kpi-unit">组</span>
          </div>
          <div className="kpi-foot">
            <span>完全重复 {overview?.dedup_exact_count ?? 0} 组</span>
            <span
              className="tabular-nums"
              style={{
                padding: '1px 7px',
                borderRadius: 999,
                background: '#fff7ed',
                color: '#c2410c',
                fontWeight: 600,
              }}
            >
              可省 {formatBytes(overview?.dedup_reclaimable_bytes ?? 0)}
            </span>
          </div>
        </button>

        <button type="button" className="kpi-card" onClick={() => onJumpView('organize')}>
          <div className="kpi-card-head">
            <span>智能整理方案</span>
            <span className="kpi-icon-badge" style={{ background: '#f5f3ff', color: '#7c3aed' }}>
              <Sparkles size={16} />
            </span>
          </div>
          <div className="kpi-value">
            {overview?.pending_proposals_count ?? 0}
            <span className="kpi-unit">条待确认</span>
          </div>
          <div className="kpi-foot">
            <span>先预演目标路径，支持一键全批撤销</span>
          </div>
        </button>
      </section>

      {/* Mid 2-Column Workspace Panels */}
      <section className="home-mid-split">
        <div className="home-panel">
          <div>
            <div className="home-panel-header">
              <div className="home-panel-title-wrap">
                <div className="home-panel-icon" style={{ background: '#eef4ff', color: '#0066ff' }}>
                  <History size={17} />
                </div>
                <div>
                  <strong style={{ fontSize: 14.5, display: 'block', color: 'var(--text-primary)' }}>
                    最近整理与重命名记录
                  </strong>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    端侧原子操作日志 · 支持按批次单键还原
                  </span>
                </div>
              </div>

              <div className="home-seg-tabs">
                {(
                  [
                    ['all', `全部 (${recentBatches.length})`],
                    ['organize', '归档整理'],
                    ['rename', '规则重命名'],
                    ['dedup', '去重清理'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`home-seg-btn ${batchFilter === key ? 'active' : ''}`}
                    onClick={() => setBatchFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredBatches.length === 0 ? (
              <div style={{ padding: '32px 12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
                暂无符合条件的整理执行记录。每一次移动、复制与批量重命名都会生成安全批次，支持随时一键还原。
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
                {filteredBatches.slice(0, 5).map((b) => {
                  const badge = formatStatusBadge(b.status);
                  const canRollback = b.status === 'completed' && b.mode !== 'dedup';
                  return (
                    <div key={b.id} className="home-batch-row">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                          <span
                            style={{
                              fontSize: 11,
                              padding: '1px 8px',
                              borderRadius: 999,
                              background: 'var(--accent-soft)',
                              color: 'var(--accent)',
                              fontWeight: 700,
                            }}
                          >
                            {b.category_label || formatModeLabel(b.mode)}
                          </span>
                          <span
                            style={{
                              fontSize: 11,
                              padding: '1px 8px',
                              borderRadius: 999,
                              background: badge.bg,
                              color: badge.color,
                              fontWeight: 600,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                            }}
                          >
                            <span
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: 999,
                                background: badge.dot,
                              }}
                            />
                            {badge.label}
                          </span>
                          <span className="tabular-nums" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                            成功 {b.success_count} 项
                            {b.failed_count > 0 ? ` · 失败 ${b.failed_count} 项` : ''}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--text-muted)',
                            marginTop: 3,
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
                          style={{ height: 29, fontSize: 11.5, padding: '0 10px' }}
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

          <div className="home-panel-footer">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <ShieldCheck size={14} color="#059669" />
              每次批量修改均记录映射表，可随时无损撤回
            </span>
            <button
              type="button"
              className="gf-link-btn"
              onClick={() => onJumpView('organize')}
            >
              <span>全部历史</span>
              <ChevronRight size={13} />
            </button>
          </div>
        </div>

        <div className="home-panel">
          <div>
            <div className="home-panel-header">
              <div className="home-panel-title-wrap">
                <div className="home-panel-icon" style={{ background: '#eef4ff', color: '#0066ff' }}>
                  <Images size={17} />
                </div>
                <div>
                  <strong style={{ fontSize: 14.5, display: 'block', color: 'var(--text-primary)' }}>
                    最近精选图集与足迹
                  </strong>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    按时空事件与地点自动聚类
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="btn"
                style={{ height: 29, fontSize: 11.5 }}
                onClick={() => onJumpView('albums')}
              >
                管理图集
              </button>
            </div>

            {!overview?.recent_albums || overview.recent_albums.length === 0 ? (
              <div style={{ padding: '32px 12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
                扫描照片并运行智能识别后，系统将自动按时间与地点聚合成图文并茂的事件图集。
              </div>
            ) : (
              <div className="home-album-grid" style={{ marginTop: 12 }}>
                {overview.recent_albums.slice(0, 4).map((album) => (
                  <div
                    key={album.id}
                    className="home-album-card"
                    onClick={() => onJumpView('albums')}
                  >
                    <div className="home-album-cover-wrap">
                      {album.cover_asset_id ? (
                        <img src={buildThumbUrl(album.cover_asset_id)} alt={album.title} />
                      ) : (
                        <div
                          style={{
                            width: '100%',
                            height: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#64748b',
                          }}
                        >
                          <ImageIcon size={24} />
                        </div>
                      )}
                      <div className="home-album-cover-gradient" />
                      <span className="home-album-count-pill">{album.asset_count} 张</span>
                      <div className="home-album-cover-title" title={album.title}>
                        {album.title}
                      </div>
                    </div>
                    <div className="home-album-meta">
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {album.location_summary || '本地智能聚合图集'}
                      </span>
                      <ChevronRight size={13} color="#94a3b8" />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="btn"
            style={{
              width: '100%',
              justifyContent: 'center',
              background: 'var(--bg-surface-low)',
              color: 'var(--accent)',
              borderColor: 'var(--accent-border)',
            }}
            onClick={() => onJumpView('albums')}
          >
            <span>浏览全部图集</span>
            <ChevronRight size={14} />
          </button>
        </div>
      </section>

      {/* Bottom Utility Strip: Author Support & Multi-Source Update */}
      <section className="home-bottom-strip">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <img
            src={authorAvatar}
            alt={AUTHOR_WECHAT_NICKNAME}
            style={{
              width: 38,
              height: 38,
              borderRadius: 11,
              objectFit: 'cover',
              border: '1.5px solid #fdba74',
            }}
          />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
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
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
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
