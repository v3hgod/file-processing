import { useEffect, useRef } from 'react';
import {
  PanelLeft,
  Brain,
  FolderPlus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import type { ActiveView, AiStatus, ScanStatus, UpdateCheckResult } from '../types/api';

interface SearchBarProps {
  activeView: ActiveView;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  query: string;
  onQueryChange: (q: string) => void;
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
    searchPlaceholder: '搜索全部图库：自然语言、标签、文件名、地级市或人物...',
  },
  mindmap: {
    title: '分类脑图',
    subtitle: '动态目录树',
    searchPlaceholder: '搜索分类节点、自然语言场景（如 海边日落）、图内文字或城市...',
  },
  albums: {
    title: '图集分类',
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
    searchPlaceholder: '输入地级市或省份名称快速定位足迹（如 濮阳市、南阳市）...',
  },
  tags: {
    title: '标签体系',
    subtitle: '预设与自定义标签管理',
    searchPlaceholder: '搜索任意标签名或分组（如 家庭合影、海滨海岛、美食打卡）...',
  },
  dedup: { title: '去重中心', subtitle: '四重安全校验 · 始终保留画质最佳原图' },
  organize: { title: '整理审核台', subtitle: '先预演后落盘 · 支持按执行类型回溯并一键撤销' },
  settings: { title: '系统设置', subtitle: 'DIY 外观主题、AI 大模型、整理命名规则、时空聚类与更新通道' },
};

export function SearchBar({
  activeView,
  sidebarCollapsed,
  onToggleSidebar,
  query,
  onQueryChange,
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
  const inputRef = useRef<HTMLInputElement>(null);
  const aiProgress = aiStatus?.progress;
  const pendingStage2 = aiStatus?.counts.pending_stage2 ?? 0;
  const pendingOcr = aiStatus?.counts.ocr_pending ?? 0;
  const failedOcr = aiStatus?.counts.ocr_failed ?? 0;
  const hasNewUpdate = Boolean(updateResult?.has_newer_version && !updateResult?.is_ignored);
  const meta = VIEW_HEADERS[activeView];
  const supportsSearch = Boolean(meta.searchPlaceholder);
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
    <header className="topbar">
      <button type="button" className="btn sidebar-toggle" onClick={onToggleSidebar}
        aria-expanded={!sidebarCollapsed} aria-controls="main-sidebar" aria-label={sidebarCollapsed ? '展开导航' : '折叠导航'}>
        <PanelLeft size={18} />
      </button>
      {supportsSearch ? (
        <div className="search-wrap">
          <Search size={15} className="search-icon" />
          <input
            ref={inputRef}
            className="search-input"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={meta.searchPlaceholder}
          />
          {query ? (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              className="search-clear-btn"
              title="清空搜索"
            >
              <X size={14} />
            </button>
          ) : (
            <kbd className="search-kbd">Ctrl+K</kbd>
          )}
        </div>
      ) : (
        <div className="topbar-view-heading">
          <span className="topbar-view-title">{meta.title}</span>
          <span className="topbar-view-sub">{meta.subtitle}</span>
        </div>
      )}

      {supportsTriage && (
        <div className="triage-tabs" title="仅对存在照片列表的时间线与分类脑图生效">
          <button
            type="button"
            className={`triage-tab ${triageFilter === 'all' ? 'active' : ''}`}
            onClick={() => onTriageChange('all')}
          >
            全部照片
          </button>
          <button
            type="button"
            className={`triage-tab ${triageFilter === 'normal' ? 'active' : ''}`}
            onClick={() => onTriageChange('normal')}
          >
            正常相册
          </button>
          <button
            type="button"
            className={`triage-tab ${triageFilter === 'junk_suspected' ? 'active' : ''}`}
            onClick={() => onTriageChange('junk_suspected')}
          >
            杂图预审
          </button>
        </div>
      )}

      <div className="topbar-actions">
        {scanStatus?.is_scanning && (
          <span className="scan-banner">
            扫描 {scanStatus.processed + scanStatus.skipped}/{scanStatus.discovered}
          </span>
        )}
        {aiProgress?.is_running && (
          <span className="scan-banner">
            人脸与场景 {aiProgress.processed + aiProgress.failed + (aiProgress.skipped ?? 0)}/{aiProgress.total}
          </span>
        )}
        {pendingOcr > 0 && (
          <span className="scan-banner" title="等待图中文字识别，包含仍受锁定保护的任务">
            文字待识别 {pendingOcr}
          </span>
        )}
        {failedOcr > 0 && (
          <button type="button" className="btn" onClick={onRetryOcr}
            title={aiStatus?.engines.ocr.last_error ?? '重试未完成的图中文字识别'}>
            重试文字识别 ({failedOcr})
          </button>
        )}
        <button
          type="button"
          className={`ver-pill ${hasNewUpdate ? 'has-update' : ''}`}
          onClick={onOpenUpdateModal}
          title="点击查看版本信息或检查更新"
        >
          {hasNewUpdate
            ? `发现新版 ${updateResult?.latest_version}`
            : `v${appVersion}`}
        </button>
        <button type="button" className="btn" onClick={onAddFolders}>
          <FolderPlus size={14} />
          添加目录
        </button>
        <button
          type="button"
          className="btn"
          disabled={!hasSources || scanStatus?.is_scanning}
          onClick={onTriggerScan}
          title="重新扫描已接入的本地文件夹"
        >
          <RefreshCw size={14} />
          {scanStatus?.is_scanning ? '扫描中' : '扫描'}
        </button>
        <button type="button" className="btn btn-subtle-warm" onClick={onOpenRename}>
          <Sparkles size={14} />
          按规则命名
        </button>
        <button
          type="button"
          className="btn"
          disabled={
            aiProgress?.is_running ||
            (pendingStage2 === 0 && (aiStatus?.counts.done_stage2 ?? 0) === 0)
          }
          onClick={onTriggerAi}
          title="运行本地人脸聚类、语义识图与图内文字识别"
        >
          <Brain size={14} />
          {aiProgress?.is_running
            ? '识别中...'
            : pendingStage2 > 0
              ? `智能识别 (${pendingStage2})`
              : '重新识别'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={onOpenVlmModal}
          title="配置主流 AI 大模型与分类提示词（输入 API Key 即可一键接入）"
        >
          <Settings2 size={14} />
          模型配置
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!hasSources}
          onClick={onOpenQuickOrganize}
          title="选定输出目录与模式后，自动生成并安全执行全库文件夹归档"
        >
          <Wand2 size={14} />
          一键整理
        </button>
      </div>
    </header>
  );
}
