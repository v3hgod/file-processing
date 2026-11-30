import {
  Calendar,
  Eraser,
  Eye,
  EyeOff,
  FolderCheck,
  FolderKanban,
  GitFork,
  Home,
  Images,
  LayoutGrid,
  Lock,
  MapPin,
  Settings,
  Tags,
  Trash2,
  Unlock,
  Users,
} from 'lucide-react';
import authorAvatar from '../assets/author-avatar.png';
import type { ActiveView, MediaSource } from '../types/api';
import { AUTHOR_WECHAT_ID, AUTHOR_WECHAT_NICKNAME } from './DonateModal';

interface SidebarProps {
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  sources: MediaSource[];
  onToggleWatchSource: (id: string, nextWatch: boolean) => void;
  onToggleLockSource: (id: string, nextLock: boolean) => void;
  onDeleteSource: (id: string) => void;
  totalPhotos: number;
  albumsCount: number;
  peopleCount: number;
  gpsTotal: number;
  tagsCount: number;
  dedupGroupsCount: number;
  pendingProposalsCount: number;
  showDonateCard?: boolean;
  onOpenDonate: () => void;
}

interface NavItemConfig {
  id: ActiveView;
  label: string;
  icon: typeof GitFork;
  count?: number | string;
  amber?: boolean;
}

export function Sidebar({
  activeView,
  onSelectView,
  sources,
  onToggleWatchSource,
  onToggleLockSource,
  onDeleteSource,
  totalPhotos,
  albumsCount,
  peopleCount,
  gpsTotal,
  tagsCount,
  dedupGroupsCount,
  pendingProposalsCount,
  showDonateCard = true,
  onOpenDonate,
}: SidebarProps) {
  const navGroups: Array<{ title: string; items: NavItemConfig[] }> = [
    {
      title: '核心工作区',
      items: [
        { id: 'home', label: '首页概览', icon: Home, count: '概览' },
        { id: 'library', label: '全部图库', icon: LayoutGrid, count: totalPhotos },
        { id: 'mindmap', label: '分类脑图', icon: GitFork, count: totalPhotos },
        { id: 'timeline', label: '时间线', icon: Calendar, count: totalPhotos },
      ],
    },
    {
      title: '智能归档',
      items: [
        { id: 'albums', label: '图集分类', icon: Images, count: albumsCount },
        { id: 'people', label: '人像墙', icon: Users, count: peopleCount },
        { id: 'places', label: '地点足迹', icon: MapPin, count: gpsTotal },
        { id: 'tags', label: '标签体系', icon: Tags, count: tagsCount },
      ],
    },
    {
      title: '清理审核',
      items: [
        {
          id: 'dedup',
          label: '去重中心',
          icon: Eraser,
          count: dedupGroupsCount > 0 ? `${dedupGroupsCount} 组` : 0,
          amber: dedupGroupsCount > 0,
        },
        {
          id: 'organize',
          label: '整理审核台',
          icon: FolderCheck,
          count: pendingProposalsCount,
          amber: pendingProposalsCount > 0,
        },
      ],
    },
  ];

  const watchingCount = sources.filter((s) => s.watch_enabled).length;

  return (
    <aside className="sidebar">
      <div className="brand-block">
        <div className="brand-box">
          <div className="brand-badge">
            <FolderKanban size={18} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="brand-title">文件处理</div>
            <div className="brand-sub">本地隐私 · 智能整理管家</div>
          </div>
        </div>
        <div className="engine-status-pill">
          <span className="engine-status-dot" />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            本地引擎就绪{watchingCount > 0 ? ` · ${watchingCount} 目录守护` : ' · 离线运行'}
          </span>
        </div>
      </div>

      <div className="nav-scroll-area">
        {navGroups.map((group) => (
          <div key={group.title} className="nav-group">
            <div className="nav-section-label">{group.title}</div>
            <nav className="nav-list">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-btn ${activeView === item.id ? 'active' : ''}`}
                    onClick={() => onSelectView(item.id)}
                  >
                    <span className="nav-btn-left">
                      <Icon size={15} />
                      <span>{item.label}</span>
                    </span>
                    {item.count !== undefined && (
                      <span className={`pill-count ${item.amber ? 'amber' : ''}`}>
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
        ))}
      </div>

      <div className="nav-section-label">
        <span>监控源目录</span>
        <span className="tabular-nums">{sources.length}</span>
      </div>
      <div className="sources-box">
        <div className="sources-scroll">
          {sources.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: '6px 8px', lineHeight: 1.5 }}>
              尚未添加文件夹，点击顶部「添加目录」开始。
            </div>
          ) : (
            sources.map((src) => (
              <div
                key={src.id}
                className={`source-item ${src.is_locked ? 'locked' : ''}`}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="source-name">
                    <span
                      className="source-dot"
                      style={{
                        background: src.is_locked
                          ? '#f59e0b'
                          : src.watch_enabled
                            ? '#10b981'
                            : '#94a3b8',
                      }}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {src.label}
                    </span>
                    <span className="tabular-nums" style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                      ({src.asset_count})
                    </span>
                  </div>
                  <div className="source-path" title={src.path}>
                    {src.path}
                  </div>
                </div>
                <div className="source-actions">
                  <button
                    type="button"
                    className="source-icon-btn"
                    onClick={() => onToggleLockSource(src.id, !src.is_locked)}
                    title={
                      src.is_locked
                        ? '图库已锁定（全库自动修改不会影响此图库，点击解锁）'
                        : '锁定此图库（锁定后全库修改不会影响其内部照片）'
                    }
                    style={{ color: src.is_locked ? '#d97706' : '#94a3b8' }}
                  >
                    {src.is_locked ? <Lock size={13} /> : <Unlock size={13} />}
                  </button>
                  <button
                    type="button"
                    className="source-icon-btn"
                    onClick={() => onToggleWatchSource(src.id, !src.watch_enabled)}
                    title={src.watch_enabled ? '后台实时监听中（点击关闭）' : '开启后台增量监控'}
                    style={{ color: src.watch_enabled ? '#059669' : '#94a3b8' }}
                  >
                    {src.watch_enabled ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                  <button
                    type="button"
                    className="source-icon-btn"
                    onClick={() => onDeleteSource(src.id)}
                    title="移除目录"
                    style={{ color: '#94a3b8' }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button
          type="button"
          className={`nav-btn ${activeView === 'settings' ? 'active' : ''}`}
          style={{
            border: activeView === 'settings' ? 'none' : '1px solid var(--border-subtle)',
            background: activeView === 'settings' ? undefined : 'rgba(255, 255, 255, 0.72)',
          }}
          onClick={() => onSelectView('settings')}
        >
          <span className="nav-btn-left">
            <Settings size={15} />
            <span>系统设置</span>
          </span>
          <span className="pill-count">DIY 偏好</span>
        </button>

        {showDonateCard && (
          <button type="button" className="donate-side-card" onClick={onOpenDonate}>
            <img src={authorAvatar} alt={AUTHOR_WECHAT_NICKNAME} className="donate-side-avatar" />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: '#9a3412' }}>
                作者：{AUTHOR_WECHAT_NICKNAME} ☕
              </div>
              <div style={{ fontSize: 11, color: '#c2410c', marginTop: 2 }}>
                微信 {AUTHOR_WECHAT_ID} · 点击扫码打赏
              </div>
            </div>
          </button>
        )}
      </div>
    </aside>
  );
}
