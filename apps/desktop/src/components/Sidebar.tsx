import {
  ChevronDown,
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
import { AUTHOR_WECHAT_NICKNAME } from './DonateModal';

interface SidebarProps {
  backgroundInert?: boolean;
  activeView: ActiveView;
  collapsed: boolean;
  onSelectView: (view: ActiveView) => void;
  sources: MediaSource[];
  onToggleWatchSource: (id: string, nextWatch: boolean) => void;
  onToggleLockSource: (id: string, nextLock: boolean) => void;
  onDeleteSource: (id: string) => void;
  totalMedia: number;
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
  backgroundInert,
  activeView,
  collapsed,
  onSelectView,
  sources,
  onToggleWatchSource,
  onToggleLockSource,
  onDeleteSource,
  totalMedia,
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
    { title: '浏览', items: [
      { id: 'library', label: '图库', icon: LayoutGrid, count: totalMedia },
      { id: 'albums', label: '相册', icon: Images, count: albumsCount },
      { id: 'people', label: '人物', icon: Users, count: peopleCount },
      { id: 'places', label: '地点足迹', icon: MapPin, count: gpsTotal },
    ] },
    { title: '整理', items: [
      { id: 'mindmap', label: '分类脑图', icon: GitFork },
      { id: 'tags', label: '标签', icon: Tags, count: tagsCount },
      { id: 'dedup', label: '去重中心', icon: Eraser, count: dedupGroupsCount, amber: dedupGroupsCount > 0 },
      { id: 'organize', label: '整理工作台', icon: FolderCheck, count: pendingProposalsCount, amber: pendingProposalsCount > 0 },
    ] },
  ];

  const watchingCount = sources.filter((source) => source.watch_enabled).length;

  return (
    <aside id="main-sidebar" className="sidebar" hidden={collapsed} inert={backgroundInert}>
      <div className="brand-block">
        <div className="brand-box">
          <div className="brand-badge">
            <FolderKanban size={18} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="brand-title">文件处理</div>
            <div className="brand-sub">本地相册</div>
          </div>
        </div>
      </div>

      <div className="nav-scroll-area">
        {navGroups.map((group) => (
          <div key={group.title} className="nav-group">
            <div className="nav-section-label">{group.title}</div>
            <nav className="nav-list" aria-label={group.title}>
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-btn ${activeView === item.id ? 'active' : ''}`}
                    data-page={item.id}
                    aria-current={activeView === item.id ? 'page' : undefined}
                    onClick={() => onSelectView(item.id)}
                  >
                    <span className="nav-btn-left">
                      <Icon size={17} strokeWidth={1.8} />
                      <span>{item.label}</span>
                    </span>
                    {typeof item.count === 'number' && item.count > 0 && (
                      <span className={`pill-count ${item.amber ? 'amber' : ''}`}>
                        {item.count.toLocaleString('zh-CN')}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
        ))}
      </div>

      <details className="sidebar-library-sources">
        <summary className="nav-section-label">
          <span>图库来源</span>
          <span>{sources.length} <ChevronDown size={13} /></span>
        </summary>
      <div className="sources-box">
        <div className="sources-scroll">
          {sources.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: '6px 8px', lineHeight: 1.5 }}>
              通过顶部「导入」添加照片目录。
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

      </details>

      <div className="sidebar-footer">
        <button type="button" className={'nav-btn ' + (activeView === 'home' ? 'active' : '')}
          onClick={() => onSelectView('home')} aria-current={activeView === 'home' ? 'page' : undefined}>
          <span className="nav-btn-left"><Home size={15} /><span>概览</span></span>
        </button>
        <button type="button" className={'nav-btn ' + (activeView === 'settings' ? 'active' : '')}
          onClick={() => onSelectView('settings')} aria-current={activeView === 'settings' ? 'page' : undefined}>
          <span className="nav-btn-left"><Settings size={15} /><span>设置</span></span>
        </button>
        {watchingCount > 0 && <span className="sidebar-monitor"><span className="engine-status-dot" />监听 {watchingCount} 个目录</span>}

        {showDonateCard && (
          <button type="button" className="donate-side-card" onClick={onOpenDonate}>
            <img src={authorAvatar} alt="" className="donate-side-avatar" />
            <span title={AUTHOR_WECHAT_NICKNAME}>支持作者</span>
          </button>
        )}
      </div>
    </aside>
  );
}
