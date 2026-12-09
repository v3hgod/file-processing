import { useEffect, useRef, useState } from 'react';
import {
  PanelLeft,
  ChevronLeft,
  ChevronRight,
  Brain,
  Ellipsis,
  ScanLine,
  FolderPlus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import type { ActiveView, AiStatus, ScanStatus, SearchMode, UpdateCheckResult } from '../types/api';

interface SearchBarProps {
  canGoBack: boolean;
  canGoForward: boolean;
  onStepView: (step: number) => void;
  activeView: ActiveView;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  query: string;
  onQueryChange: (q: string) => void;
  searchMode: SearchMode;
  onSearchModeChange: (mode: SearchMode) => void;
  triageFilter: 'all' | 'normal' | 'junk_suspected';
  onTriageChange: (mode: 'all' | 'normal' | 'junk_suspected') => void;
  scanStatus: ScanStatus | null;
  aiStatus: AiStatus | null;
  appVersion: string;
  updateResult: UpdateCheckResult | null;
  onOpenUpdateModal: () => void;
  onAddFolders: () => void;
  onTriggerScan: () => void;
  onOpenQuickOrganize: () => void;
  onOpenRename: () => void;
  onTriggerAi: () => void;
  onRetryOcr: () => void;
  onOpenVlmModal: () => void;
  hasSources: boolean;
}

const VIEW_HEADERS: Record<ActiveView, { title: string; subtitle: string; searchPlaceholder?: string }> = {
  home: { title: '图库总览', subtitle: '本地隐私 · 智能归档 · 安全可撤销' },
  library: {
    title: '图库',
    subtitle: '全量内容总览与多维筛选',
    searchPlaceholder: '搜索照片、人物、地点或图中文字',
  },
  mindmap: {
    title: '分类脑图',
    subtitle: '动态目录树',
    searchPlaceholder: '搜索分类节点、自然语言场景（如 海边日落）、图内文字或城市...',
  },
  albums: {
    title: '相册',
    subtitle: '事件与旅行相册',
    searchPlaceholder: '按图集名称、主题分类或地级市筛选相册（如 杭州市、事件主题）...',
  },
  people: {
    title: '人像墙',
    subtitle: '本地人脸聚类',
    searchPlaceholder: '输入人物名称或编号快速查找人物...',
  },
  places: {
    title: '地点足迹',
    subtitle: '按中国地级市与海外都市聚合',
    searchPlaceholder: '搜索城市或地区',
  },
  tags: {
    title: '标签体系',
    subtitle: '预设与自定义标签管理',
    searchPlaceholder: '搜索任意标签名或分组（如 家庭合影、海滨海岛、美食打卡）...',
  },
  dedup: { title: '去重中心', subtitle: '四重安全校验 · 始终保留画质最佳原图' },
  organize: { title: '整理工作台', subtitle: '先预演后落盘 · 支持按执行类型回溯并一键撤销' },
  settings: { title: '系统设置', subtitle: 'DIY 外观主题、AI 大模型、整理命名规则、时空聚类与更新通道' },
};

export function SearchBar({
  canGoBack, canGoForward, onStepView,
  activeView,
  sidebarCollapsed,
  onToggleSidebar,
  query,
  onQueryChange,
  searchMode,
  onSearchModeChange,
  triageFilter,
  onTriageChange,
  scanStatus,
  aiStatus,
  appVersion,
  updateResult,
  onOpenUpdateModal,
  onAddFolders,
  onTriggerScan,
  onOpenQuickOrganize,
  onOpenRename,
  onTriggerAi,
  onRetryOcr,
  onOpenVlmModal,
  hasSources,
}: SearchBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [compositionText, setCompositionText] = useState<string | null>(null);
  const hasSearchModes = activeView === 'library' || activeView === 'mindmap';
  const aiProgress = aiStatus?.progress;
  const pendingStage2 = aiStatus?.counts.pending_stage2 ?? 0;
  const pendingOcr = aiStatus?.counts.ocr_pending ?? 0;
  const failedOcr = aiStatus?.counts.ocr_failed ?? 0;
  const hasNewUpdate = Boolean(updateResult?.has_newer_version && !updateResult?.is_ignored);
  const meta = VIEW_HEADERS[activeView];
  const supportsSearch = Boolean(meta.searchPlaceholder);
  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        moreButton.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [menuOpen]);

  const runAction = (action: () => void) => {
    setMenuOpen(false);
    action();
  };
  const supportsTriage = activeView === 'mindmap';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        if (inputRef.current) {
          e.preventDefault();
          inputRef.current.focus();
          inputRef.current.select();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <header className="topbar photo-command-bar">
      <div className="photo-command-context">
        <button type="button" className="btn command-icon" onClick={onToggleSidebar}
          aria-expanded={!sidebarCollapsed} aria-controls="main-sidebar" aria-label={sidebarCollapsed ? '展开导航' : '折叠导航'}>
          <PanelLeft size={17} />
        </button>
        <div className="view-history" role="group" aria-label="页面导航">
          <button type="button" aria-label="上一页面" title="上一页面" disabled={!canGoBack} onClick={() => onStepView(-1)}><ChevronLeft size={17} /></button>
          <button type="button" aria-label="下一页面" title="下一页面" disabled={!canGoForward} onClick={() => onStepView(1)}><ChevronRight size={17} /></button>
        </div>
        <span className="command-title">{meta.title}</span>
      </div>

      {supportsSearch && <div className="command-search-group">
        <div className="search-wrap">
          <Search size={15} className="search-icon" aria-hidden="true" />
          <input ref={inputRef} className="search-input" value={compositionText ?? query} aria-label={meta.title + '搜索'}
            onCompositionStart={(event) => { composing.current = true; setCompositionText(event.currentTarget.value); }}
            onCompositionEnd={(event) => {
              composing.current = false;
              setCompositionText(null);
              onQueryChange(event.currentTarget.value);
            }}
            onChange={(event) => composing.current ? setCompositionText(event.target.value) : onQueryChange(event.target.value)}
            placeholder={hasSearchModes ? {
              auto: '输入人物全名、文件名或关键词',
              text: '搜索文件名、人物、地点或图中文字',
              name: '输入文件名或人物姓名',
              semantic: '描述照片内容，如「海边日落」',
            }[searchMode] : meta.searchPlaceholder} />
          {query ? (
            <button type="button" onClick={() => onQueryChange('')} className="search-clear-btn" aria-label="清空搜索">
              <X size={14} />
            </button>
          ) : <kbd className="search-kbd">Ctrl K</kbd>}
        </div>
        {hasSearchModes && <select className="search-mode" aria-label="搜索方式" value={searchMode}
          onChange={(event) => onSearchModeChange(event.target.value as SearchMode)}>
          <option value="auto">人物优先</option>
          <option value="text">文字搜索</option>
          <option value="name">仅搜名称</option>
          <option value="semantic">智能搜索</option>
        </select>}
      </div>}
      {supportsTriage && <div className="triage-tabs" aria-label="照片预审范围">
        {([['all', '全部'], ['normal', '正常'], ['junk_suspected', '待预审']] as const).map(([value, label]) => (
          <button type="button" key={value} className={'triage-tab ' + (triageFilter === value ? 'active' : '')}
            aria-pressed={triageFilter === value} onClick={() => onTriageChange(value)}>{label}</button>
        ))}
      </div>}

      <div className="topbar-actions">
        {(scanStatus?.is_scanning || aiProgress?.is_running || pendingOcr > 0) && (
          <span className="command-progress" role="status">
            <ScanLine size={15} />
            <span>{scanStatus?.is_scanning ? '扫描中 ' + (scanStatus.processed + scanStatus.skipped) + '/' + scanStatus.discovered
              : aiProgress?.is_running ? '识别中 ' + (aiProgress.processed + aiProgress.failed + (aiProgress.skipped ?? 0)) + '/' + aiProgress.total
              : '待识字 ' + pendingOcr}</span>
          </span>
        )}
        <button type="button" className="btn command-import" onClick={onAddFolders} aria-label="导入本地目录">
          <FolderPlus size={16} /> <span>导入</span>
        </button>
        <div className="command-more" ref={menuRef}>
          <button type="button" className="btn command-icon" ref={moreButton} onClick={() => setMenuOpen(!menuOpen)}
            aria-expanded={menuOpen} aria-controls="photo-command-menu" aria-label="更多功能" title="更多功能">
            <Ellipsis size={19} />
            {(hasNewUpdate || failedOcr > 0) && <span className="command-indicator" />}
          </button>
          {menuOpen && <div className="command-menu" id="photo-command-menu">
            <div className="command-menu-group">
              <button type="button" disabled={!hasSources || scanStatus?.is_scanning} onClick={() => runAction(onTriggerScan)}>
                <RefreshCw size={16} /> 重新扫描目录
              </button>
              <button type="button" disabled={aiProgress?.is_running || (pendingStage2 === 0 && !aiStatus?.counts.done_stage2)}
                onClick={() => runAction(onTriggerAi)}>
                <Brain size={16} /> {pendingStage2 > 0 ? '本地识别（' + pendingStage2 + '）' : '重新识别'}
              </button>
              {failedOcr > 0 && <button type="button" onClick={() => runAction(onRetryOcr)}>
                <ScanLine size={16} /> 重试文字识别（{failedOcr}）
              </button>}
            </div>
            <div className="command-menu-group">
              <button type="button" onClick={() => runAction(onOpenRename)}><Sparkles size={16} /> 按规则命名</button>
              <button type="button" disabled={!hasSources} onClick={() => runAction(onOpenQuickOrganize)}>
                <Wand2 size={16} /> 按范围整理
              </button>
              <button type="button" onClick={() => runAction(onOpenVlmModal)}><Settings2 size={16} /> 模型配置</button>
              <button type="button" onClick={() => runAction(onOpenUpdateModal)}><RefreshCw size={16} />
                {hasNewUpdate ? '发现 ' + updateResult?.latest_version : '检查更新'} <small>v{appVersion}</small>
              </button>
            </div>
          </div>}
        </div>
      </div>
    </header>
  );
}
