import {
  Calendar,
  Eraser,
  Eye,
  EyeOff,
  FolderCheck,
  GitFork,
  Home,
  Images,
  MapPin,
  Trash2,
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
  onDeleteSource: (id: string) => void;
  totalPhotos: number;
  albumsCount: number;
  peopleCount: number;
  gpsTotal: number;
  dedupGroupsCount: number;
  pendingProposalsCount: number;
  onOpenDonate: () => void;
}

export function Sidebar({
  activeView,
  onSelectView,
  sources,
  onToggleWatchSource,
  onDeleteSource,
  totalPhotos,
  albumsCount,
  peopleCount,
  gpsTotal,
  dedupGroupsCount,
  pendingProposalsCount,
  onOpenDonate,
}: SidebarProps) {
  const navItems: Array<{
    id: ActiveView;
    label: string;
    icon: typeof GitFork;
    count?: number | string;
    amber?: boolean;
  }> = [
    { id: 'home', label: '首页概览', icon: Home, count: '首页' },
    { id: 'mindmap', label: '分类脑图', icon: GitFork, count: totalPhotos },
    { id: 'timeline', label: '时间线', icon: Calendar, count: totalPhotos },
    { id: 'albums', label: '图集分类', icon: Images, count: albumsCount },
    { id: 'people', label: '人像墙', icon: Users, count: peopleCount },
    { id: 'places', label: '地点足迹', icon: MapPin, count: gpsTotal },
    {
      id: 'dedup',
      label: '去重中心',
      icon: Eraser,
      count: dedupGroupsCount > 0 ? `${dedupGroupsCount} 组` : 0,
      amber: dedupGroupsCount > 0,
    },
    { id: 'organize', label: '整理审核台', icon: FolderCheck, count: pendingProposalsCount },
  ];

  return (
    <aside className="sidebar">
      <div className="brand-box">
        <div className="brand-badge">文</div>
        <div>
          <div className="brand-title">文件处理</div>
          <div className="brand-sub">纯中文 · 本地隐私文件管家</div>
        </div>
      </div>

      <div className="nav-section-label">核心工作台</div>
      <nav className="nav-list">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={`nav-btn ${activeView === item.id ? 'active' : ''}`}
              onClick={() => onSelectView(item.id)}
            >
              <span className="nav-btn-left">
                <Icon size={16} />
                <span>{item.label}</span>
              </span>
              {item.count !== undefined && (
                <span className={`pill-count ${item.amber ? 'amber' : ''}`}>{item.count}</span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="nav-section-label">已接入本地目录 ({sources.length})</div>
      <div className="sources-box">
        <div className="sources-scroll">
          {sources.length === 0 ? (
            <div style={{ fontSize: 12, color: '#94a3b8', padding: '6px 10px' }}>
              尚未添加文件夹，点击右上角「添加文件夹」开始。
            </div>
          ) : (
            sources.map((src) => (
              <div key={src.id} className="source-item">
                <div style={{ minWidth: 0 }}>
                  <div className="source-name">
                    {src.label} ({src.asset_count})
                  </div>
                  <div className="source-path" title={src.path}>
                    {src.path}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => onToggleWatchSource(src.id, !src.watch_enabled)}
                    title={src.watch_enabled ? '后台实时监听中（点击关闭）' : '开启后台增量监控'}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      color: src.watch_enabled ? '#059669' : '#94a3b8',
                      padding: 2,
                    }}
                  >
                    {src.watch_enabled ? <Eye size={14} /> : <EyeOff size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteSource(src.id)}
                    title="移除目录"
                    style={{
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      color: '#94a3b8',
                      padding: 2,
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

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
    </aside>
  );
}
