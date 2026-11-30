import { useEffect, useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { api } from '../api/client';
import type { RenamePreset, RenamePreviewItem, RenameVariable } from '../types/api';

interface RenameModalProps {
  open: boolean;
  onClose: () => void;
  assetIds?: string[];
  nodeId?: string | null;
  albumId?: string | null;
  personId?: string | null;
  city?: string | null;
  scopeLabel: string;
  defaultTemplate?: string;
  customPresets?: Array<{ id: string; name: string; template: string }>;
  onCompleted: () => Promise<void>;
}

export function RenameModal({
  open,
  onClose,
  assetIds,
  nodeId,
  albumId,
  personId,
  city,
  scopeLabel,
  defaultTemplate,
  customPresets = [],
  onCompleted,
}: RenameModalProps) {
  const [presets, setPresets] = useState<RenamePreset[]>([]);
  const [variables, setVariables] = useState<RenameVariable[]>([]);
  const [template, setTemplate] = useState(defaultTemplate || '{YYYYMMDD}_{地点}_{小类}_{序号}');
  const [forceGlobal, setForceGlobal] = useState(false);
  const [preview, setPreview] = useState<{ key: string; items: RenamePreviewItem[] }>();
  const [previewPage, setPreviewPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  const hasNarrowScope = Boolean(
    (assetIds && assetIds.length > 0) ||
      albumId ||
      personId ||
      city ||
      (nodeId && nodeId !== 'domain_photo'),
  );
  const effectiveScopeLabel = forceGlobal ? '全部已扫描未锁定照片' : scopeLabel;

  useEffect(() => {
    if (!open) return;
    setResultMsg(null);
    setForceGlobal(false);
    if (defaultTemplate) {
      setTemplate(defaultTemplate);
    }
    void api.getRenamePresets().then((res) => {
      setPresets(res.presets);
      setVariables(res.variables);
    });
  }, [open, defaultTemplate]);

  const requestBody = JSON.stringify(forceGlobal ? { template, node_id: 'domain_photo' } : {
    template,
    asset_ids: assetIds?.length ? assetIds : undefined,
    album_id: !assetIds?.length ? albumId ?? undefined : undefined,
    person_id: !assetIds?.length && !albumId ? personId ?? undefined : undefined,
    city: !assetIds?.length && !albumId && !personId ? city ?? undefined : undefined,
    node_id: !assetIds?.length && !albumId && !personId && !city ? nodeId ?? undefined : undefined,
  });
  const previewKey = revision + ':' + requestBody;
  const items = preview?.key === previewKey ? preview.items : [];

  useEffect(() => {
    if (!open) return;
    const payload = JSON.parse(requestBody) as Parameters<typeof api.previewRename>[0];
    setPreviewPage(0);
    setPreview(undefined);
    if (!payload.template.trim()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api.previewRename(payload, controller.signal).then((result) => {
        if (!controller.signal.aborted) setPreview({ key: previewKey, items: result.items });
      }).catch((error) => {
        if (!controller.signal.aborted) setResultMsg(String(error));
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, requestBody, previewKey]);

  if (!open) return null;

  const changedItems = items.filter((it) => it.changed);
  const allPresets = [...presets, ...customPresets];

  const handleExecute = async () => {
    if (changedItems.length === 0) return;
    setExecuting(true);
    try {
      const res = await api.executeRename(
        changedItems.map((it) => ({ asset_id: it.asset_id, new_name: it.new_name })),
        `规则重命名 · ${effectiveScopeLabel}`,
      );
      setResultMsg(
        `已完成重命名：成功 ${res.success_count} 项，失败 ${res.failed_count} 项（批号 ${res.batch_id}，可在审核台执行历史按类型查看或一键撤销）`,
      );
      await onCompleted();
      setRevision((value) => value + 1);
    } catch (error) {
      setResultMsg(String(error));
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(820px, 95vw)',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <div style={{ fontSize: 16.5, fontWeight: 800, color: 'var(--text-primary)' }}>
              ✨ 按场景、属性与类型一键规则命名
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  padding: '2px 10px',
                  borderRadius: 999,
                  background: hasNarrowScope && !forceGlobal ? 'var(--accent-soft)' : 'var(--bg-muted)',
                  color: hasNarrowScope && !forceGlobal ? 'var(--accent)' : 'var(--text-secondary)',
                  border: hasNarrowScope && !forceGlobal ? '1px solid var(--accent-border)' : '1px solid var(--border-subtle)',
                }}
              >
                当前作用域：{effectiveScopeLabel}（{items.length} 张可改）
              </span>
              {hasNarrowScope && (
                <button
                  type="button"
                  className="btn"
                  style={{ height: 24, fontSize: 11.5, padding: '0 8px' }}
                  onClick={() => setForceGlobal((v) => !v)}
                >
                  {forceGlobal ? '返回限定范围' : '切换为全库命名'}
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              border: 'none',
              background: 'var(--bg-muted)',
              borderRadius: '50%',
              width: 30,
              height: 30,
              cursor: 'pointer',
              color: 'var(--text-secondary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {allPresets.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`btn ${template === p.template ? 'btn-primary' : ''}`}
              style={{ height: 30, fontSize: 12 }}
              onClick={() => setTemplate(p.template)}
            >
              {p.name}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            placeholder="自定义命名规则模板，例如 {YYYYMMDD}_{地点}_{小类}_{序号}"
            style={{
              flex: 1,
              height: 38,
              borderRadius: 9,
              border: '1px solid #cbd5e1',
              padding: '0 12px',
              fontSize: 13.5,
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={() => setRevision((value) => value + 1)}
            disabled={loading}
          >
            刷新预览
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#64748b' }}>点击插入变量：</span>
          {variables.map((v) => (
            <button
              key={v.token}
              type="button"
              className="btn"
              style={{ height: 26, fontSize: 11.5, padding: '0 8px', background: '#f8fafc' }}
              onClick={() =>
                setTemplate((prev) =>
                  prev.endsWith('_') || prev.length === 0 ? `${prev}${v.token}` : `${prev}_${v.token}`,
                )
              }
            >
              ＋ {v.label} {v.token}
            </button>
          ))}
        </div>

        {resultMsg && <div className="scan-banner">{resultMsg}</div>}

        <div
          style={{
            flex: 1,
            minHeight: 200,
            overflowY: 'auto',
            border: '1px solid #e2e8f0',
            borderRadius: 10,
            background: '#f8fafc',
          }}
        >
          {items.length === 0 ? (
            <div className="empty-state" style={{ minHeight: 180 }}>
              当前范围内没有可重命名的照片
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ background: '#eef2f7', textAlign: 'left', color: '#475569' }}>
                  <th style={{ padding: '8px 12px' }}>当前场景</th>
                  <th style={{ padding: '8px 12px' }}>原文件名</th>
                  <th style={{ padding: '8px 12px' }}>新文件名预览</th>
                </tr>
              </thead>
              <tbody>
                {items.slice(previewPage * 150, (previewPage + 1) * 150).map((it) => (
                  <tr key={it.asset_id} style={{ borderTop: '1px solid #e2e8f0', background: '#fff' }}>
                    <td style={{ padding: '7px 12px', color: '#64748b' }}>{it.scene_label}</td>
                    <td title={it.current_path} style={{ padding: '7px 12px', color: '#475569' }}>{it.old_name}</td>
                    <td style={{ padding: '7px 12px', fontWeight: 600, color: it.changed ? '#2563eb' : '#94a3b8' }}>
                      {it.new_name}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {items.length > 150 && <div className="workbench-actions">
          <button type="button" className="btn" disabled={previewPage === 0} onClick={() => setPreviewPage(previewPage - 1)}>上一页</button>
          <span>预览 {previewPage + 1} / {Math.ceil(items.length / 150)} 页 · 共 {items.length} 项</span>
          <button type="button" className="btn" disabled={(previewPage + 1) * 150 >= items.length}
            onClick={() => setPreviewPage(previewPage + 1)}>下一页</button>
        </div>}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#64748b' }}>
            即将原地重命名 {changedItems.length} 个文件（自动保留扩展名与避让同名冲突）
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={loading || executing || changedItems.length === 0}
              onClick={() => void handleExecute()}
            >
              {executing ? <Sparkles size={14} /> : <Check size={14} />}
              {executing ? '重命名中...' : `一键执行重命名 (${changedItems.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
