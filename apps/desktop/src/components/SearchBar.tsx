import { Brain, FolderPlus, RefreshCw, Search, Settings2, Sparkles, X } from 'lucide-react';
import type { AiStatus, ScanStatus, UpdateCheckResult } from '../types/api';

interface SearchBarProps {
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
  onOpenRename: () => void;
  onTriggerAi: () => void;
  onOpenVlmModal: () => void;
  hasSources: boolean;
}

export function SearchBar({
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
  onOpenRename,
  onTriggerAi,
  onOpenVlmModal,
  hasSources,
}: SearchBarProps) {
  const aiProgress = aiStatus?.progress;
  const pendingStage2 = aiStatus?.counts.pending_stage2 ?? 0;
  const hasNewUpdate = Boolean(updateResult?.has_newer_version && !updateResult?.is_ignored);

  return (
    <header className="topbar">
      <div className="search-wrap">
        <Search size={16} className="search-icon" />
        <input
          className="search-input"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="超级找图：自然语言描述（如 海边日落）、图内文字、人物姓名、城市..."
        />
        {query && (
          <button
            type="button"
            onClick={() => onQueryChange('')}
            style={{
              position: 'absolute',
              right: 8,
              border: 'none',
              background: 'transparent',
              cursor: 'pointer',
              color: '#64748b',
            }}
            title="清空搜索"
          >
            <X size={15} />
          </button>
        )}
      </div>

      <div className="triage-tabs">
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

      <div className="topbar-actions">
        {scanStatus?.is_scanning && (
          <span className="scan-banner">
            扫描：{scanStatus.processed + scanStatus.skipped}/{scanStatus.discovered}
          </span>
        )}
        {aiProgress?.is_running && (
          <span className="scan-banner">
            智能识别：{aiProgress.processed}/{aiProgress.total}
          </span>
        )}
        <button
          type="button"
          className={`ver-pill ${hasNewUpdate ? 'has-update' : ''}`}
          onClick={onOpenUpdateModal}
          title="点击查看版本信息或检查更新"
        >
          {hasNewUpdate
            ? `发现新版 ${updateResult?.latest_version}`
            : `版本 ${appVersion} · 检查更新`}
        </button>
        <button type="button" className="btn" onClick={onAddFolders}>
          <FolderPlus size={15} />
          添加文件夹
        </button>
        <button
          type="button"
          className="btn"
          disabled={!hasSources || scanStatus?.is_scanning}
          onClick={onTriggerScan}
          title="重新扫描已接入的本地文件夹"
        >
          <RefreshCw size={15} />
          {scanStatus?.is_scanning ? '扫描中' : '扫描'}
        </button>
        <button type="button" className="btn btn-amber" onClick={onOpenRename}>
          <Sparkles size={15} />
          按规则命名
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={
            aiProgress?.is_running ||
            (pendingStage2 === 0 && (aiStatus?.counts.done_stage2 ?? 0) === 0)
          }
          onClick={onTriggerAi}
          title="运行本地人脸聚类、语义识图与图内文字识别"
        >
          <Brain size={15} />
          {aiProgress?.is_running
            ? '识别中...'
            : pendingStage2 > 0
              ? `智能识别 (${pendingStage2})`
              : '重新识别'}
        </button>
        <button type="button" className="btn" onClick={onOpenVlmModal} title="可选视觉大模型设置">
          <Settings2 size={15} />
        </button>
      </div>
    </header>
  );
}
