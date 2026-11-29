import { useEffect, useState } from 'react';
import { CheckCircle2, Download, ExternalLink, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { api } from '../api/client';
import type { UpdateCheckResult, UpdateConfig, UpdateDownloadState } from '../types/api';

interface UpdateModalProps {
  open: boolean;
  onClose: () => void;
  currentVersion: string;
  checkResult: UpdateCheckResult | null;
  downloadState: UpdateDownloadState | null;
  onCheckNow: () => Promise<void>;
  onStartDownload: (res: UpdateCheckResult) => Promise<void>;
  onIgnoreVersion: (ver: string) => Promise<void>;
}

export function UpdateModal({
  open,
  onClose,
  currentVersion,
  checkResult,
  downloadState,
  onCheckNow,
  onStartDownload,
  onIgnoreVersion,
}: UpdateModalProps) {
  const [checking, setChecking] = useState(false);
  const [showChannelSettings, setShowChannelSettings] = useState(false);
  const [cfg, setCfg] = useState<UpdateConfig | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (!open) return;
    void api.getVersion().then((v) => setCfg(v.update_config));
  }, [open]);

  if (!open) return null;

  const isElectron = Boolean(window.organizerBridge?.installUpdate);

  const handleOpenBrowser = async () => {
    const url = checkResult?.download_url || checkResult?.backup_download_url;
    if (!url) return;
    if (window.organizerBridge?.openExternal) {
      await window.organizerBridge.openExternal(url);
    } else {
      window.open(url, '_blank');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#fff',
          borderRadius: 16,
          padding: 22,
          width: 520,
          maxWidth: '94vw',
          boxShadow: '0 24px 60px rgba(15,23,42,0.28)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontSize: 16, fontWeight: 800 }}>版本检测与升级中心</div>
          <button
            type="button"
            onClick={onClose}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}
          >
            <X size={18} />
          </button>
        </div>

        <div
          style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            padding: 14,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>
              当前版本：{currentVersion}
              {checkResult?.has_newer_version && (
                <span style={{ color: '#c2410c', marginLeft: 8 }}>
                  → 发现新版 {checkResult.latest_version}
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: '#64748b', marginTop: 3 }}>
              {checkResult?.message || '点击右侧按钮探测可用更新通道（支持 GitHub 主源/备用源/局域网自定义源）'}
              {checkResult?.channel_used ? ` · 当前通道：${checkResult.channel_used}` : ''}
            </div>
            {checkResult?.status === 'offline' && checkResult.errors && checkResult.errors.length > 0 && (
              <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 3, wordBreak: 'break-all' }}>
                诊断：{checkResult.errors[0]}
              </div>
            )}
          </div>

          <button
            type="button"
            className="btn"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              try {
                await onCheckNow();
              } finally {
                setChecking(false);
              }
            }}
          >
            <RefreshCw size={14} />
            {checking ? '检测中...' : '立即检查'}
          </button>
        </div>

        {checkResult?.has_newer_version && (
          <div
            style={{
              background: '#eff6ff',
              border: '1px solid #bfdbfe',
              borderRadius: 12,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, color: '#1e40af' }}>
              新版本 {checkResult.latest_version} 更新内容
              {checkResult.size_bytes
                ? `（约 ${(checkResult.size_bytes / 1024 / 1024).toFixed(1)} 兆）`
                : ''}
            </div>
            {checkResult.changelog.length > 0 && (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: '#334155', lineHeight: 1.6 }}>
                {checkResult.changelog.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}

            {downloadState?.is_downloading && (
              <div>
                <div style={{ fontSize: 12, color: '#1d4ed8', marginBottom: 4 }}>
                  正在下载更新包并校验完整性：{downloadState.progress_percent}%
                </div>
                <div style={{ height: 7, background: '#dbeafe', borderRadius: 999, overflow: 'hidden' }}>
                  <div
                    style={{
                      height: '100%',
                      width: `${downloadState.progress_percent}%`,
                      background: '#2563eb',
                    }}
                  />
                </div>
              </div>
            )}

            {downloadState?.error && (
              <div style={{ fontSize: 12, color: '#dc2626' }}>下载失败：{downloadState.error}</div>
            )}

            {downloadState?.installer_path && !downloadState.is_downloading && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  background: '#ecfdf5',
                  border: '1px solid #a7f3d0',
                  borderRadius: 9,
                  padding: '8px 12px',
                  fontSize: 12.5,
                  color: '#047857',
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ShieldCheck size={16} />
                  下载完成{downloadState.verified_sha256 ? '且安全校验通过' : ''}
                </span>
                {isElectron && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      if (downloadState.installer_path && window.organizerBridge?.installUpdate) {
                        void window.organizerBridge.installUpdate(downloadState.installer_path);
                      }
                    }}
                  >
                    立即退出并安装
                  </button>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
              {isElectron && checkResult.download_url && !downloadState?.installer_path && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={downloadState?.is_downloading}
                  onClick={() => void onStartDownload(checkResult)}
                >
                  <Download size={14} />
                  一键下载并校验更新
                </button>
              )}
              {(checkResult.download_url || checkResult.backup_download_url) && (
                <button type="button" className="btn" onClick={() => void handleOpenBrowser()}>
                  <ExternalLink size={14} />
                  浏览器手动下载
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => void onIgnoreVersion(checkResult.latest_version)}
              >
                忽略此版本
              </button>
            </div>
          </div>
        )}

        {checkResult?.status === 'latest' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: '#047857' }}>
            <CheckCircle2 size={16} />
            当前版本已是最新，所有数据保留在本机中。
          </div>
        )}

        <div>
          <button
            type="button"
            className="btn"
            style={{ height: 30, fontSize: 12 }}
            onClick={() => setShowChannelSettings(!showChannelSettings)}
          >
            {showChannelSettings ? '收起更新源设置' : '配置多端 / 局域网更新源'}
          </button>

          {showChannelSettings && cfg && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={cfg.auto_check}
                  onChange={(e) => setCfg({ ...cfg, auto_check: e.target.checked })}
                />
                启动软件时自动静默检查版本更新
              </label>
              <input
                value={cfg.primary_url}
                onChange={(e) => setCfg({ ...cfg, primary_url: e.target.value })}
                placeholder="主更新清单地址 (GitHub Raw version.json)"
                style={{ height: 34, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px', fontSize: 12 }}
              />
              <input
                value={cfg.backup_url}
                onChange={(e) => setCfg({ ...cfg, backup_url: e.target.value })}
                placeholder="备用更新清单地址 (GitHub Releases / 镜像 version.json)"
                style={{ height: 34, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px', fontSize: 12 }}
              />
              <input
                value={cfg.custom_url}
                onChange={(e) => setCfg({ ...cfg, custom_url: e.target.value })}
                placeholder="自定义 / 局域网端口更新清单地址（可选）"
                style={{ height: 34, borderRadius: 8, border: '1px solid #cbd5e1', padding: '0 10px', fontSize: 12 }}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 32, fontSize: 12 }}
                  onClick={async () => {
                    await api.saveUpdateConfig(cfg);
                    setSavedNotice(true);
                    setTimeout(() => setSavedNotice(false), 2000);
                  }}
                >
                  保存更新源
                </button>
                {savedNotice && <span style={{ fontSize: 12, color: '#059669' }}>已保存</span>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
